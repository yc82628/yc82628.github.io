// FretFree Tuner demo: replays real guitar recordings (demos/fretfree-frames.json, copied from the
// tuner's test fixtures) through the same PitchTracker the app uses, and plots what the raw
// detector heard next to what the tuner actually shows.
(function () {
    'use strict';

    const root = document.getElementById('fretfree-demo');
    if (!root) return;

    // ---- PitchTracker, copied from fretfree-tuner/www/js/pitch.js (v0.6.0) ----
    function median(values) {
        const s = [...values].sort((a, b) => a - b);
        const m = s.length >> 1;
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }

    class PitchTracker {
        constructor({ historySize = 7, octaveTolerance = 80, onsetRatio = 1.6, envHalfLifeMs = 250, minOnsetRms = 0.01, anchorClarity = 0.95, lowerFrames = 3 } = {}) {
            Object.assign(this, { historySize, octaveTolerance, onsetRatio, envHalfLifeMs, minOnsetRms, anchorClarity, lowerFrames });
            this.env = 0;
            this.lastT = 0;
            this.reset();
        }
        reset() {
            this.history = [];
            this.anchor = null;
            this.anchorClarityHeard = 0;
            this.lowerRun = 0;
        }
        update(freq, rms, t, clarity = 1) {
            const dt = this.lastT ? Math.max(0, t - this.lastT) : 0;
            this.lastT = t;
            const decayed = this.env * Math.pow(0.5, dt / this.envHalfLifeMs);
            if (rms > this.minOnsetRms && rms > decayed * this.onsetRatio) this.reset();
            this.env = Math.max(rms, decayed);
            if (!freq) return null;
            const confident = clarity >= this.anchorClarity;
            let folded = false;
            if (this.anchor) {
                const c = 1200 * Math.log2(freq / this.anchor);
                const below = Math.abs(c + 1200) < this.octaveTolerance;
                this.lowerRun = below && clarity > this.anchorClarityHeard && clarity >= 0.97 ? this.lowerRun + 1 : 0;
                if (this.lowerRun >= this.lowerFrames) {
                    this.anchor /= 2;
                    this.history = this.history.map((h) => h / 2);
                    this.anchorClarityHeard = clarity;
                    this.lowerRun = 0;
                } else if (Math.abs(c - 1200) < this.octaveTolerance) { freq /= 2; folded = true; }
                else if (below) { freq *= 2; folded = true; }
            } else if (!confident) {
                return null;
            }
            this.history.push(freq);
            if (this.history.length > this.historySize) this.history.shift();
            const m = median(this.history);
            if (confident && this.history.length >= 3) {
                this.anchor = m;
                if (!folded) this.anchorClarityHeard = Math.max(this.anchorClarityHeard, clarity);
            }
            return m;
        }
    }

    // ---- Helpers ----
    const NAMES = ['C', 'C\u266F', 'D', 'D\u266F', 'E', 'F', 'F\u266F', 'G', 'G\u266F', 'A', 'A\u266F', 'B'];
    const noteName = (f) => {
        const midi = Math.round(69 + 12 * Math.log2(f / 440));
        return NAMES[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
    };
    const cents = (f, ref) => 1200 * Math.log2(f / ref);
    const WRONG = 300; // more than 3 semitones off counts as a wrong reading (same rule as the tests)

    const canvas = root.querySelector('canvas');
    const ctx2d = canvas.getContext('2d');
    const tabs = root.querySelector('.ff-tabs');
    const replayBtn = root.querySelector('#ff-replay');
    const rawOut = root.querySelector('.ff-raw');
    const shownOut = root.querySelector('.ff-shown');
    const summary = root.querySelector('.ff-summary');
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let passages = [];
    let current = null;   // { passage, points: [{t, raw, shown}], stats }
    let progress = 1;     // 0..1 share of the passage drawn
    let anim = null;

    function analyse(p) {
        const tr = new PitchTracker();
        const points = [];
        let raw = 0, rawWrong = 0, shown = 0, wrong = 0;
        for (const [t, rms, f, c] of p.frames) {
            const out = tr.update(f, rms, t, c ?? 0);
            if (f) { raw++; if (Math.abs(cents(f, p.hz)) > WRONG) rawWrong++; }
            if (out !== null) { shown++; if (Math.abs(cents(out, p.hz)) > WRONG) wrong++; }
            points.push({ t, raw: f, shown: out });
        }
        return { passage: p, points, stats: { raw, rawWrong, shown, wrong }, duration: p.frames[p.frames.length - 1][0] };
    }

    function colour(name) {
        return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    }

    // y axis: cents from the target note, from 1.25 octaves below to 1.25 above
    const Y_MIN = -1500, Y_MAX = 1500;

    function draw() {
        if (!current) return;
        const dpr = window.devicePixelRatio || 1;
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
        }
        const c = ctx2d;
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.clearRect(0, 0, w, h);

        const padL = 100, padR = 14, padT = 14, padB = 26;
        const plotW = w - padL - padR, plotH = h - padT - padB;
        const { passage, points, duration } = current;
        const x = (t) => padL + (t / duration) * plotW;
        const y = (ct) => padT + (1 - (Math.max(Y_MIN, Math.min(Y_MAX, ct)) - Y_MIN) / (Y_MAX - Y_MIN)) * plotH;

        const muted = colour('--muted'), line = colour('--line'), ok = colour('--ok'), bad = colour('--bad'), accent = colour('--accent-ink');
        const mono = '500 11px "JetBrains Mono", Consolas, monospace';

        // Guide lines: the real note, an octave above, an octave below
        c.font = mono;
        c.textBaseline = 'middle';
        for (const [ct, label] of [[1200, 'octave up'], [0, passage.note], [-1200, 'octave down']]) {
            c.strokeStyle = ct === 0 ? ok : line;
            c.lineWidth = ct === 0 ? 1.5 : 1;
            c.setLineDash(ct === 0 ? [] : [4, 4]);
            c.beginPath(); c.moveTo(padL, y(ct)); c.lineTo(w - padR, y(ct)); c.stroke();
            c.fillStyle = ct === 0 ? ok : muted;
            c.textAlign = 'right';
            c.fillText(label, padL - 8, y(ct));
        }
        c.setLineDash([]);

        // Time axis
        c.fillStyle = muted;
        c.textAlign = 'center';
        c.textBaseline = 'alphabetic';
        for (let s = 0; s * 1000 <= duration; s++) c.fillText(s + ' s', x(s * 1000), h - 6);

        const until = progress * duration;

        // Raw detector readings: dots, red when they're a wrong note
        for (const p of points) {
            if (p.t > until) break;
            if (!p.raw) continue;
            const ct = cents(p.raw, passage.hz);
            c.fillStyle = Math.abs(ct) > WRONG ? bad : muted;
            c.globalAlpha = Math.abs(ct) > WRONG ? 0.85 : 0.5;
            c.beginPath(); c.arc(x(p.t), y(ct), 2.2, 0, Math.PI * 2); c.fill();
        }
        c.globalAlpha = 1;

        // What the tuner shows: a line
        c.strokeStyle = accent;
        c.lineWidth = 2.5;
        c.lineJoin = 'round';
        c.beginPath();
        let pen = false;
        for (const p of points) {
            if (p.t > until) break;
            if (p.shown === null) { pen = false; continue; }
            const px = x(p.t), py = y(cents(p.shown, passage.hz));
            if (pen) c.lineTo(px, py); else { c.moveTo(px, py); pen = true; }
        }
        c.stroke();

        // Playhead while replaying
        if (progress < 1) {
            c.strokeStyle = accent;
            c.globalAlpha = 0.35;
            c.lineWidth = 1;
            c.beginPath(); c.moveTo(x(until), padT); c.lineTo(x(until), padT + plotH); c.stroke();
            c.globalAlpha = 1;
        }
    }

    function readout() {
        const { passage, points, duration, stats } = current;
        const until = progress * duration;
        let lastRaw = null, lastShown = null;
        for (const p of points) {
            if (p.t > until) break;
            if (p.raw) lastRaw = p.raw;
            if (p.shown !== null) lastShown = p.shown;
        }
        // Like the tuner: near the target, show the target note and how many cents off it is
        const fmt = (f) => {
            if (!f) return '&ndash;';
            const ct = Math.round(cents(f, passage.hz));
            const name = Math.abs(ct) < 150 ? `${passage.note} ${ct >= 0 ? '+' : '\u2212'}${Math.abs(ct)}\u00A2` : noteName(f);
            return `${name} <small>${f.toFixed(1)} Hz</small>`;
        };
        rawOut.innerHTML = fmt(lastRaw);
        rawOut.classList.toggle('wrong', !!lastRaw && Math.abs(cents(lastRaw, passage.hz)) > WRONG);
        shownOut.innerHTML = fmt(lastShown);
        shownOut.classList.toggle('wrong', !!lastShown && Math.abs(cents(lastShown, passage.hz)) > WRONG);

        if (progress >= 1) {
            summary.hidden = false;
            summary.innerHTML =
                `<span><strong class="bad">${stats.rawWrong} of ${stats.raw}</strong> raw readings were the wrong note</span>` +
                `<span><strong class="good">${stats.wrong} of ${stats.shown}</strong> readings the tuner showed were wrong</span>`;
        } else {
            summary.hidden = true;
        }
    }

    function render() { draw(); readout(); }

    function play() {
        cancelAnimationFrame(anim);
        if (reduceMotion) { progress = 1; render(); return; }
        const start = performance.now();
        const total = current.duration;
        const step = (now) => {
            progress = Math.min(1, (now - start) / total);
            render();
            if (progress < 1) anim = requestAnimationFrame(step);
        };
        progress = 0;
        anim = requestAnimationFrame(step);
    }

    function select(i) {
        current = analyse(passages[i]);
        tabs.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
        play();
    }

    fetch('demos/fretfree-frames.json')
        .then((r) => r.json())
        .then((data) => {
            passages = data.passages;
            tabs.innerHTML = '';
            passages.forEach((p, i) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'btn';
                b.textContent = p.label;
                b.addEventListener('click', () => select(i));
                tabs.appendChild(b);
            });
            // Start on drop D: the hardest case, where the raw detector is wrong most of the time
            const start = Math.max(0, passages.findIndex((p) => p.note === 'D2'));
            current = analyse(passages[start]);
            tabs.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(start === j)));
            progress = 1;
            render();
        })
        .catch(() => { summary.hidden = false; summary.textContent = 'Could not load the recording.'; });

    replayBtn.addEventListener('click', () => { if (current) play(); });
    window.addEventListener('resize', draw);
    // Redraw in the new colours when the light/dark toggle changes the theme
    new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
})();
