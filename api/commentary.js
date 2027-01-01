// Vercel function for the Pong demo: turns one game event into one line of commentary.
// The API key stays here (set ANTHROPIC_API_KEY in the Vercel project). The prompt is
// built from a few checked numbers, so this can't be used as a free chatbot on your key.
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = 'claude-haiku-5-5';   // no server-side refusal fallback on Haiku; a refusal just skips the line
const OPPONENTS = {
    human: 'a second human player',
    easy: 'the computer on easy',
    normal: 'the computer on normal',
    hard: 'the computer on hard',
    adaptive: 'the adaptive computer, which plays better when it is behind',
    neural: 'a small neural net trained by neuroevolution',
};
const SYSTEM = 'You are the commentator for a retro Pong game on a developer\'s portfolio site. ' +
    'Player A is the visitor. Reply with one short, playful line of commentary, at most 15 words. ' +
    'Keep it friendly. No emoji, no quotation marks.';

const count = n => Number.isInteger(n) && n >= 0 && n <= 999;

// shortcut: counts requests per visitor in this function instance only, so a new instance starts from zero;
// move it to a shared store (such as Upstash Redis) if the key ever gets abused.
const recent = new Map();
function tooMany(ip) {
    const now = Date.now(), r = recent.get(ip);
    if (!r || now - r.start > 60_000) {
        if (recent.size > 5000) recent.clear();
        recent.set(ip, { start: now, n: 1 });
        return false;
    }
    return ++r.n > 15;      // the page asks at most once every 5 seconds
}

let client;

module.exports = async (req, res) => {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

    let body;
    try { body = req.body || {}; } catch (e) { body = {}; }   // Vercel throws on reading a malformed JSON body
    const { event, scorer, rally, scoreA, scoreB, opponent } = body;
    const valid = ['point', 'rally'].includes(event) && (event === 'rally' || ['A', 'B'].includes(scorer)) &&
        count(rally) && count(scoreA) && count(scoreB) && Object.hasOwn(OPPONENTS, opponent);
    if (!valid) return res.status(400).json({ error: 'Not a Pong event' });

    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    if (tooMany(ip)) return res.status(429).json({ error: 'Too many requests' });
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'Commentary is not set up' });

    const score = `Score: Player A ${scoreA}, Player B ${scoreB}. Player B is ${OPPONENTS[opponent]}.`;
    const prompt = event === 'point'
        ? `Player ${scorer} just scored after a rally of ${rally} returns. ${score}`
        : `The rally has reached ${rally} returns and is still going. ${score}`;

    try {
        client ||= new Anthropic({ timeout: 15_000 });   // a line that arrives later than this is no use to the game
        const msg = await client.messages.create({
            model: MODEL,
            max_tokens: 4000,                             // room for thinking; the prompt keeps the reply short
            output_config: { effort: 'low' },
            system: SYSTEM,
            messages: [{ role: 'user', content: prompt }],
        });
        const text = msg.stop_reason === 'refusal' ? ''
            : msg.content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim();
        if (!text) return res.status(502).json({ error: 'No commentary this time' });
        return res.status(200).json({ line: text.slice(0, 200) });
    } catch (err) {
        console.error('commentary failed:', err instanceof Anthropic.APIError ? `${err.status} ${err.message}` : err);
        return res.status(err instanceof Anthropic.RateLimitError ? 429 : 502).json({ error: 'Commentator unavailable' });
    }
};
