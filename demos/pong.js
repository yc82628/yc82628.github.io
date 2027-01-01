/* ==========================================================================
   Pong: a browser port of my first Python project (Pong-Game/main.py, turtle).

   Same rules and numbers as the original:
   - 800 x 600 field, paddles at x = ±350 (20 x 100), ball 20 x 20
   - ball moves dx = 2, dy = -2 each step, bounces at y = ±290
   - a point is scored when the ball passes x = ±390, then it restarts in the middle
   - W/S and ↑/↓ move the paddles

   Added for the web demo: start/pause, touch controls, smooth paddle movement
   (held keys glide, and paddles stay on the field), and game AI. Every computer
   player "presses" up, stay or down at a fixed rate, 20 units per press:
   1. rule-based and predictive opponents (easy / normal / hard / adaptive)
   2. a "show the AI's aim" overlay
   3. a small neural net, trained in the browser by neuroevolution
   4. optional commentary from a language model, via /api/commentary
   5. an AI-vs-AI demo that plays until someone presses Start
   ========================================================================== */

const canvas = document.querySelector('#pong');
const ctx = canvas.getContext('2d');
const W = 800, H = 600;

const startBtn = document.querySelector('#pong-start');
const resetBtn = document.querySelector('#pong-reset');
const opponentSel = document.querySelector('#pong-opponent');
const aimBtn = document.querySelector('#pong-aim');
const trainBtn = document.querySelector('#pong-train');
const talkBtn = document.querySelector('#pong-talk');
const statusLine = document.querySelector('#pong-status');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

// turtle puts (0, 0) in the centre with y pointing up; canvas puts it top-left with y down
const toX = x => x + W / 2;
const toY = y => H / 2 - y;

// The Python loop ran as fast as the computer allowed. 3 steps per screen
// refresh gives roughly the speed it had on a typical laptop.
const STEPS_PER_FRAME = 3;
const AIM_COLOR = '#00ffee';
const HUMAN_SPEED = 10;      // units per frame while a key is held
const PADDLE_LIMIT = 260;    // paddle centre; at 250 a ball bouncing at y = 290 sits exactly on the catch edge and slips by
const NET_EVERY = 2;         // the neural net presses every 2 frames: the quickest reactions of any computer player

// One game. a / b are each computer player's memory (press timer, aim).
function newState() {
    return {
        scoreA: 0, scoreB: 0,
        paddleA: 0, paddleB: 0,           // paddle centre y
        ball: { x: 0, y: 0, dx: 2, dy: -2 },
        hitsA: 0, hitsB: 0,               // returns, for training and commentary
        a: { timer: 0 }, b: { timer: 0 },
    };
}

let game = newState();
let demo = newState();       // the game shown before Start and while training
let running = false;
let fresh = true;            // nobody has pressed Start since the last reset
let showAim = false;
let rallyStart = 0;          // game.hitsA + hitsB when the current rally began

/* ---------- One step of the original main loop ---------- */
function step(g) {
    const ball = g.ball;
    ball.x += ball.dx;
    ball.y += ball.dy;

    // Border checking
    if (ball.y > 290)  { ball.y = 290;  ball.dy *= -1; }
    if (ball.y < -290) { ball.y = -290; ball.dy *= -1; }

    if (ball.x > 390)  { ball.x = 0; ball.y = 0; ball.dx *= -1; g.scoreA += 1; }
    if (ball.x < -390) { ball.x = 0; ball.y = 0; ball.dx *= -1; g.scoreB += 1; }

    // Paddle & ball collision
    if (ball.x > 340 && ball.x < 350 && ball.y < g.paddleB + 40 && ball.y > g.paddleB - 40) {
        ball.x = 340;
        ball.dx *= -1;
        g.hitsB += 1;
    }
    if (ball.x < -340 && ball.x > -350 && ball.y < g.paddleA + 40 && ball.y > g.paddleA - 40) {
        ball.x = -340;
        ball.dx *= -1;
        g.hitsA += 1;
    }
}

/* ---------- Computer players ----------
   A brain sees the game from the right-hand paddle (the left paddle gets a
   mirrored view, so one brain can play either side). It is asked once every
   `every` frames, like a player pressing a key, and answers 1 (up), -1 (down)
   or 0 (stay). */

function view(g, side) {
    const b = g.ball;
    return side === 'b'
        ? { ball: b, me: g.paddleB, lead: g.scoreB - g.scoreA }
        : { ball: { x: -b.x, y: b.y, dx: -b.dx, dy: b.dy }, me: g.paddleA, lead: g.scoreA - g.scoreB };
}

// The ball's route to the paddle (x = 340), bouncing off y = ±290
function pathTo(ball) {
    const pts = [[ball.x, ball.y]];
    let { x, y, dy } = ball;
    const sx = Math.abs(ball.dx);
    while (x < 340) {
        const toWall = ((dy > 0 ? 290 : -290) - y) / dy;
        const toPaddle = (340 - x) / sx;
        const s = Math.min(toWall, toPaddle);
        x += sx * s;
        y += dy * s;
        if (s === toWall) dy = -dy;
        pts.push([x, y]);
    }
    return pts;
}

function seek(v, m, target) {
    m.target = target;                    // remembered for the aim overlay
    const diff = target - v.me;
    return diff > 10 ? 1 : diff < -10 ? -1 : 0;
}

// A random error picked once per rally, so the computer can be beaten without its aim jittering
function rallyError(v, m, size) {
    if (v.ball.dx < 0) { m.err = undefined; return 0; }
    if (m.err === undefined) m.err = (Math.random() * 2 - 1) * size;
    return m.err;
}

// Where the ball will arrive. Ball going away: back to the middle.
const arrival = v => (v.ball.dx < 0 ? 0 : pathTo(v.ball).at(-1)[1]);

const brains = {
    // Rule-based: chase the ball where it is now
    easy:     { every: 3, think: (v, m) => seek(v, m, v.ball.y + rallyError(v, m, 60)) },
    // Predictive: the original web opponent, about 15 presses a second and up to 45 units off
    normal:   { every: 4, think: (v, m) => seek(v, m, arrival(v) + rallyError(v, m, 45)) },
    hard:     { every: 3, think: (v, m) => seek(v, m, arrival(v) + rallyError(v, m, 35)) },   // still misses about 1 ball in 20
    // Adaptive: sloppier when it's ahead, sharper when it's behind, so games stay close
    adaptive: { every: 3, think: (v, m) => seek(v, m, arrival(v) + rallyError(v, m, Math.min(150, Math.max(0, 45 + 30 * v.lead)))) },
    // Neural net: see "Neuroevolution" below
    neural:   { every: NET_EVERY, think: v => netMove(champion, v) },
};

function tick(g, side, brain) {
    const m = g[side];
    if (++m.timer >= brain.every) {
        m.timer = 0;
        m.dir = brain.think(view(g, side), m);
    }
    // Each press is spread over the frames until the next one, so the paddle glides instead of jumping 20
    g[side === 'a' ? 'paddleA' : 'paddleB'] += (m.dir || 0) * 20 / brain.every;
}

const onField = y => Math.max(-PADDLE_LIMIT, Math.min(PADDLE_LIMIT, y));

// One screen refresh: the original steps, then each computer player moves
function frame(g, brainA, brainB) {
    for (let i = 0; i < STEPS_PER_FRAME; i++) step(g);
    if (brainA) tick(g, 'a', brainA);
    if (brainB) tick(g, 'b', brainB);
    g.paddleA = onField(g.paddleA);
    g.paddleB = onField(g.paddleB);
}

/* ---------- Neuroevolution ----------
   A tiny neural net: 6 inputs -> 6 hidden neurons (tanh) -> 1 output (up / stay / down).
   Training: each of 50 nets plays 36 rallies against a perfect wall, from 9
   paddle starting points, served both at the wall and straight at the net. The 10 that return the ball most often are kept,
   and their children (mixed weights plus small random changes) fill the rest
   of the next generation. */
const INPUTS = 6, HIDDEN = 6;
const N_WEIGHTS = HIDDEN * (INPUTS + 1) + HIDDEN + 1;   // 49
const POP = 50, KEEP = 10, MAX_GENERATIONS = 150, EVALS_PER_FRAME = 1;
const STARTS = [-240, -180, -120, -60, 0, 60, 120, 180, 240];   // paddles don't reset after a point, so the net must cope from anywhere
const SERVES = [[-2, -2], [-2, 2], [2, -2], [2, 2]];           // to the wall first, and straight at the net like after a point
const RETURNS_PER_RALLY = 6;
const MAX_RETURNS = STARTS.length * SERVES.length * RETURNS_PER_RALLY;   // 60

// Trained with this same code and pasted in, so the neural opponent works before anyone trains one.
// Picked from several runs: in long games against the other computers it misses about 1 ball in 5,000.
const PRETRAINED = [-0.223, -0.087, -0.386, 0.825, 0.193, 0.35, -0.499, 0.428, -0.249, 0.997, 0.625, 0.262, -0.453,
    0.585, 0.499, -0.932, -0.089, -0.48, -0.384, 0.113, -0.657, -0.529, 0.658, -0.273, -0.713, 0.233,
    -0.309, 0.251, -0.867, 0.911, 0.407, 0.061, -0.35, -0.788, 0.237, -0.058, -0.272, -0.34, -0.057,
    -1.06, 0.05, -0.863, -0.681, 0.846, -0.694, -0.16, 0.556, -0.457, -0.691];
let champion = PRETRAINED;
let trainer = null;          // { gen, pop, best, history } while training

function netMove(w, v) {
    const x = [v.ball.x / 400, v.ball.y / 300, v.ball.dx / 2, v.ball.dy / 2, v.me / 300, (v.ball.y - v.me) / 300];
    let out = w[N_WEIGHTS - 1];
    for (let h = 0; h < HIDDEN; h++) {
        const base = h * (INPUTS + 1);
        let s = w[base];
        for (let i = 0; i < INPUTS; i++) s += w[base + 1 + i] * x[i];
        out += w[HIDDEN * (INPUTS + 1) + h] * Math.tanh(s);
    }
    return out > 0.3 ? 1 : out < -0.3 ? -1 : 0;
}

// Returns against a perfect wall. A near miss scores a little, so early random nets can still be ranked.
function fitness(w) {
    const brain = { every: NET_EVERY, think: v => netMove(w, v) };
    let fit = 0, returns = 0;
    for (const start of STARTS) for (const [dx, dy] of SERVES) {
        const g = newState();
        g.paddleB = start;
        Object.assign(g.ball, { dx, dy });
        for (let f = 0; f < 20000 && g.hitsB < RETURNS_PER_RALLY; f++) {
            const y = g.ball.y, p = g.paddleB;
            g.paddleA = g.ball.y;         // the wall never misses
            frame(g, null, brain);
            if (g.scoreA) { fit += 1 - Math.min(Math.abs(y - p), 600) / 600; break; }
        }
        returns += g.hitsB;
    }
    return { fit: fit + returns, returns };
}

// shortcut: training shares the page's main thread, a few nets per frame; move it to a Web Worker for bigger nets or populations.
// Scoring only a few nets per frame also slows a generation down to about a third of a second, so it can be watched.
function trainFrame() {
    const t = trainer;
    for (let i = 0; i < EVALS_PER_FRAME && t.scored.length < POP; i++) {
        const w = t.pop[t.scored.length];
        t.scored.push({ w, ...fitness(w) });
    }
    if (t.scored.length < POP) return;

    const ranked = t.scored.sort((p, q) => q.fit - p.fit);
    if (!t.best || ranked[0].fit > t.best.fit) t.best = ranked[0];
    t.gen += 1;
    t.history.push(t.best.returns);
    if (t.best.returns === MAX_RETURNS || t.gen === MAX_GENERATIONS) return stopTraining();

    const parents = ranked.slice(0, KEEP).map(p => p.w);
    const pick = () => parents[Math.floor(Math.random() * KEEP)];
    t.scored = ranked.slice(0, KEEP);       // the parents are already scored: the pop starts with them
    t.pop = parents.concat(Array.from({ length: POP - KEEP }, () => {
        const mum = pick(), dad = pick();
        return mum.map((w, i) => (Math.random() < 0.5 ? w : dad[i]) + (Math.random() < 0.15 ? (Math.random() * 2 - 1) * 0.5 : 0));
    }));
}

// Plays live while training: always the best net found so far (stands still until the first generation is scored)
const trainee = { every: NET_EVERY, think: v => (trainer.best ? netMove(trainer.best.w, v) : 0) };

function startTraining() {
    setRunning(false);
    demo = newState();
    trainer = {
        gen: 0, best: null, history: [], scored: [],
        pop: Array.from({ length: POP }, () => Array.from({ length: N_WEIGHTS }, () => Math.random() * 2 - 1)),
    };
    trainBtn.textContent = 'Stop training';
    statusLine.textContent = `Training a neural net from scratch: ${POP} random nets, the best ${KEEP} of each generation become parents.`;
}

function stopTraining() {
    const t = trainer;
    trainer = null;
    trainBtn.textContent = 'Train the AI';
    if (!t.best) { statusLine.textContent = ''; return; }
    champion = t.best.w;
    opponentSel.value = 'neural';
    game.b = { timer: 0 };
    demo = newState();
    statusLine.textContent = `Trained for ${t.gen} generations: the best net returns ${t.best.returns} of ${MAX_RETURNS} balls. ` +
        'Player B is now this net. Press Start to play it.';
}

/* ---------- Commentary (optional, needs the /api/commentary function) ---------- */
let talk = false, talking = false, lastTalk = -Infinity;

async function comment(event) {
    if (!talk || talking || performance.now() - lastTalk < 5000) return;   // at most one line every 5 seconds
    talking = true;
    lastTalk = performance.now();
    try {
        const res = await fetch('/api/commentary', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...event, scoreA: game.scoreA, scoreB: game.scoreB, opponent: opponentSel.value }),
        });
        statusLine.textContent = res.ok ? (await res.json()).line : 'The commentator is offline right now.';
    } catch (e) {
        statusLine.textContent = 'The commentator is offline right now.';
    } finally {
        talking = false;
    }
}

const held = new Set();       // keys held down right now
const keyDir = (up, down) => (held.has(up) ? 1 : 0) - (held.has(down) ? 1 : 0);

function playFrame() {
    game.paddleA += HUMAN_SPEED * keyDir('w', 's');
    if (opponentSel.value === 'human') game.paddleB += HUMAN_SPEED * keyDir('ArrowUp', 'ArrowDown');
    const { scoreA, scoreB } = game;
    const hitsBefore = game.hitsA + game.hitsB;
    frame(game, null, brains[opponentSel.value]);      // "human" has no brain: arrow keys move B
    const hits = game.hitsA + game.hitsB, rally = hits - rallyStart;
    if (game.scoreA !== scoreA || game.scoreB !== scoreB) {
        comment({ event: 'point', scorer: game.scoreA !== scoreA ? 'A' : 'B', rally });
        rallyStart = hits;
    } else if (hits > hitsBefore && rally % 10 === 0) {
        comment({ event: 'rally', rally });
    }
}

/* ---------- Drawing: same black screen and white squares as turtle ---------- */
function rect(cx, cy, w, h) {
    ctx.fillRect(toX(cx) - w / 2, toY(cy) - h / 2, w, h);
}

function draw(g) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#fff';
    rect(-350, g.paddleA, 20, 100);
    rect(350, g.paddleB, 20, 100);
    rect(g.ball.x, g.ball.y, 20, 20);

    ctx.font = '24px "Courier New", Courier, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`Player A: ${g.scoreA}  Player B: ${g.scoreB}`, W / 2, toY(260));

    if (showAim) drawAim(g);
}

// For each computer player with the ball coming its way: the ball's real path, and the spot it is steering for
function drawAim(g) {
    ctx.save();
    ctx.strokeStyle = AIM_COLOR;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    for (const side of ['a', 'b']) {
        const m = g[side], v = view(g, side), flip = side === 'a' ? -1 : 1;
        if (m.target === undefined || v.ball.dx < 0) continue;
        ctx.beginPath();
        for (const [x, y] of pathTo(v.ball)) ctx.lineTo(toX(flip * x), toY(y));
        ctx.stroke();
        ctx.strokeRect(toX(flip * 350) - 14, toY(m.target) - 14, 28, 28);
    }
    ctx.restore();
}

function message(title, sub) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.font = '28px "Courier New", Courier, monospace';
    ctx.fillText(title, W / 2, H / 2 + 10);
    if (sub) {
        ctx.font = '16px "Courier New", Courier, monospace';
        ctx.fillText(sub, W / 2, H / 2 + 44);
    }
}

function drawTraining() {
    const t = trainer;
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.font = '16px "Courier New", Courier, monospace';
    ctx.fillText(`Training: generation ${t.gen}, best net returns ${t.best ? t.best.returns : 0} / ${MAX_RETURNS}`, 20, H - 76);
    ctx.fillText('Live: best net so far (right) vs computer: normal (left)', 20, H - 56);

    // Best returns per generation, along the bottom
    ctx.strokeStyle = AIM_COLOR;
    ctx.lineWidth = 2;
    ctx.beginPath();
    t.history.forEach((r, i) => ctx.lineTo(20 + i * (W - 40) / MAX_GENERATIONS, H - 14 - (r / MAX_RETURNS) * 30));
    ctx.stroke();
}

function loop() {
    if (trainer) trainFrame();             // may finish training
    if (trainer) {
        frame(demo, brains.normal, trainee);
        draw(demo);
        drawTraining();
    } else if (running) {
        playFrame();
        draw(game);
    } else if (fresh && !reduceMotion.matches) {
        frame(demo, brains.normal, brains.neural);
        draw(demo);
        message('Press Start to play', 'Demo: computer (normal) vs neural net');
    } else {
        draw(game);
        message('Press Start to play');
    }
    requestAnimationFrame(loop);
}

/* ---------- Controls ---------- */
function setRunning(on) {
    if (on && trainer) stopTraining();
    running = on;
    if (on) fresh = false;
    startBtn.textContent = on ? 'Pause' : 'Start';
    if (on) canvas.focus({ preventScroll: true });
}

function reset() {
    game = newState();
    demo = newState();
    rallyStart = 0;
    fresh = true;
}

startBtn.addEventListener('click', () => setRunning(!running));
resetBtn.addEventListener('click', () => {
    if (trainer) stopTraining();
    setRunning(false);
    reset();
});
opponentSel.addEventListener('change', () => { game.b = { timer: 0 }; });
aimBtn.addEventListener('click', () => {
    showAim = !showAim;
    aimBtn.setAttribute('aria-pressed', showAim);
});
trainBtn.addEventListener('click', () => (trainer ? stopTraining() : startTraining()));
talkBtn.addEventListener('click', () => {
    talk = !talk;
    talkBtn.setAttribute('aria-pressed', talk);
    statusLine.textContent = talk ? 'Commentary on: the commentator chimes in on points and long rallies.' : '';
});

// Keys: same bindings as the original (W/S for A, Up/Down for B). A held key moves the paddle every frame.
const keyName = e => (e.key.length === 1 ? e.key.toLowerCase() : e.key);
document.addEventListener('keydown', e => {
    const key = keyName(e);
    const arrows = opponentSel.value === 'human' && (key === 'ArrowUp' || key === 'ArrowDown');
    if (!running || !(key === 'w' || key === 's' || arrows)) return;
    e.preventDefault();       // stop the arrow keys from scrolling the page mid-game
    held.add(key);
});
document.addEventListener('keyup', e => held.delete(keyName(e)));
addEventListener('blur', () => held.clear());   // a key released in another window never sends keyup here

// Touch / mouse drag: move Player A's paddle to where you drag on the field
function dragTo(e) {
    const box = canvas.getBoundingClientRect();
    const y = ((e.clientY - box.top) / box.height) * H;   // screen pixels -> game pixels
    game.paddleA = onField(H / 2 - y);
}
canvas.addEventListener('pointerdown', e => {
    if (!running) setRunning(true);
    canvas.setPointerCapture(e.pointerId);
    dragTo(e);
});
canvas.addEventListener('pointermove', e => {
    if (canvas.hasPointerCapture(e.pointerId)) dragTo(e);
});

// Pause automatically if the visitor scrolls the game out of view
new IntersectionObserver(entries => {
    if (!entries[0].isIntersecting && running) setRunning(false);
}).observe(canvas);

loop();
