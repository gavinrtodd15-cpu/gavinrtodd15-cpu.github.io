/*
 * Goalie Showdown: a retro lacrosse shooting game.
 * Uses GoalieBrain (ai.js) to predict where the player will shoot.
 */
(function () {
  "use strict";

  // ---- Constants ---------------------------------------------------------
  const W = 320;
  const H = 240;
  const GOAL = { x: 100, y: 52, w: 120, h: 120 };
  const SHOTS_PER_GAME = 10;
  const SHOT_CLOCK = 4;        // seconds to shoot
  const FLIGHT_TIME = 0.5;     // seconds the ball is in the air
  const RESULT_TIME = 1.3;     // seconds the result message stays up
  const AIM_MIN = -0.12;       // aim can go a bit outside the posts (wide shot)
  const AIM_MAX = 1.12;
  const AIM_SPEED = 0.9;       // keyboard aim speed, goal-widths per second
  const REACH_X = 0.15;        // how far the goalie + stick can cover
  const REACH_Y = 0.3;
  const DIVE_SPEED = 3.2;      // speed of the goalie's committed dive
  const REACT_SPEED = 1.0;     // speed once it reacts to the real ball
  const BALL_START = { x: 160, y: 232 };

  const ZONE_NAMES = ["top left", "top middle", "top right", "low left", "low middle", "low right"];
  const ZONE_CENTERS = [
    { x: 1 / 6, y: 0.25 }, { x: 0.5, y: 0.25 }, { x: 5 / 6, y: 0.25 },
    { x: 1 / 6, y: 0.75 }, { x: 0.5, y: 0.75 }, { x: 5 / 6, y: 0.75 },
  ];

  const COLORS = {
    red: "#ff1e1e",
    white: "#f4f4f4",
    grey: "#8c8c8c",
    black: "#0a0a0a",
  };

  // ---- DOM ---------------------------------------------------------------
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const overlay = document.getElementById("overlay");
  const overlayTitle = document.getElementById("overlayTitle");
  const overlayText = document.getElementById("overlayText");
  const overlayBest = document.getElementById("overlayBest");
  const startBtn = document.getElementById("startBtn");
  const soundBtn = document.getElementById("soundBtn");
  const brainStatus = document.getElementById("brainStatus");
  const zoneCells = Array.from(document.querySelectorAll("#brainGrid .zone"));

  const brain = new window.GoalieBrain();

  // ---- Game state --------------------------------------------------------
  const state = {
    mode: "title",           // title | aiming | flight | result | over
    shot: 0,
    goals: 0,
    reads: 0,                // shots where the goalie guessed the right zone
    clock: SHOT_CLOCK,
    aim: { x: 0.5, y: 0.5 },
    goalie: { x: 0.5, y: 0.55, facing: 1 },
    target: null,
    shotZone: null,
    guess: null,
    diveTo: null,
    reactDelay: 0.3,
    elapsed: 0,
    result: null,
    resultTimer: 0,
    ball: null,
    time: 0,
  };
  const keys = new Set();

  // ---- Helpers -----------------------------------------------------------
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  function zoneOf(point) {
    const col = clamp(Math.floor(clamp(point.x, 0, 0.999) * 3), 0, 2);
    const row = point.y < 0.5 ? 0 : 1;
    return row * 3 + col;
  }

  function toScreen(p) {
    return { x: GOAL.x + p.x * GOAL.w, y: GOAL.y + p.y * GOAL.h };
  }

  function moveToward(obj, target, maxStep) {
    const dx = target.x - obj.x;
    const dy = target.y - obj.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= maxStep || dist === 0) {
      obj.x = target.x;
      obj.y = target.y;
    } else {
      obj.x += (dx / dist) * maxStep;
      obj.y += (dy / dist) * maxStep;
    }
    if (Math.abs(dx) > 0.01) obj.facing = dx < 0 ? -1 : 1;
  }

  function progress() {
    return state.shot / (SHOTS_PER_GAME - 1);
  }

  // ---- Best score (per-browser convenience only) -------------------------
  function loadBest() {
    try {
      return Number(localStorage.getItem("goalieShowdownBest")) || 0;
    } catch (e) {
      return 0;
    }
  }

  function saveBest(value) {
    try {
      localStorage.setItem("goalieShowdownBest", String(value));
    } catch (e) {
      /* storage unavailable: ignore */
    }
  }

  // ---- Sound (tiny Web Audio bleeps) -------------------------------------
  let audio = null;
  let soundOn = true;

  function beep(freq, duration, type, slideTo, delay) {
    if (!soundOn) return;
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
      const start = audio.currentTime + (delay || 0);
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = type || "square";
      osc.frequency.setValueAtTime(freq, start);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + duration);
      gain.gain.setValueAtTime(0.08, start);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain).connect(audio.destination);
      osc.start(start);
      osc.stop(start + duration);
    } catch (e) {
      /* audio unavailable: play silently */
    }
  }

  const sfx = {
    shoot: () => beep(220, 0.1, "square", 520),
    goal: () => {
      beep(523, 0.1, "square", null, 0);
      beep(659, 0.1, "square", null, 0.1);
      beep(784, 0.18, "square", null, 0.2);
    },
    save: () => beep(140, 0.25, "triangle", 60),
    wide: () => beep(330, 0.25, "sawtooth", 110),
  };

  soundBtn.addEventListener("click", () => {
    soundOn = !soundOn;
    soundBtn.textContent = soundOn ? "Sound: On" : "Sound: Off";
    soundBtn.setAttribute("aria-pressed", String(soundOn));
  });

  // ---- Goalie Brain panel ------------------------------------------------
  function hideBrain() {
    zoneCells.forEach((cell) => {
      cell.style.setProperty("--heat", 0.05);
      cell.querySelector("b").textContent = "?";
      cell.classList.remove("guess", "shot");
    });
    brainStatus.textContent = brain.shots === 0
      ? "No shots yet. The goalie is guessing."
      : "The goalie is reading you...";
  }

  function revealBrain(probs) {
    const max = Math.max(...probs);
    zoneCells.forEach((cell, i) => {
      cell.style.setProperty("--heat", (probs[i] / max) * 0.85);
      cell.querySelector("b").textContent = Math.round(probs[i] * 100) + "%";
      cell.classList.toggle("guess", i === state.guess);
      cell.classList.toggle("shot", i === state.shotZone);
    });
  }

  // ---- Game flow ---------------------------------------------------------
  function startGame() {
    brain.reset();
    state.shot = 0;
    state.goals = 0;
    state.reads = 0;
    state.aim = { x: 0.5, y: 0.5 };
    overlay.hidden = true;
    startBtn.blur();
    canvas.focus({ preventScroll: true });
    startShot();
  }

  function startShot() {
    state.mode = "aiming";
    state.clock = SHOT_CLOCK;
    state.goalie.x = 0.5;
    state.goalie.y = 0.55;
    state.ball = null;
    state.result = null;
    state.target = null;
    hideBrain();
  }

  function shoot() {
    if (state.mode !== "aiming") return;

    state.target = { x: state.aim.x, y: state.aim.y };
    state.shotZone = zoneOf(state.target);

    // The AI commits to a guess before it sees the ball.
    const probs = brain.probabilities();
    const explore = lerp(0.3, 0.12, progress());
    state.guess = brain.guess(explore);
    state.diveTo = ZONE_CENTERS[state.guess];
    state.reactDelay = lerp(0.32, 0.2, progress());

    revealBrain(probs);
    brainStatus.textContent = "Goalie dives " + ZONE_NAMES[state.guess] + "...";

    state.elapsed = 0;
    state.mode = "flight";
    sfx.shoot();
  }

  function resolveShot() {
    const t = state.target;
    const g = state.goalie;
    const wide = t.x < 0 || t.x > 1 || t.y < 0 || t.y > 1;
    const saved = !wide && Math.abs(t.x - g.x) < REACH_X && Math.abs(t.y - g.y) < REACH_Y;
    const read = state.guess === state.shotZone;

    state.result = wide ? "wide" : saved ? "save" : "goal";
    if (state.result === "goal") state.goals += 1;
    if (read) state.reads += 1;

    // Ball motion after the shot resolves.
    const end = toScreen(t);
    const side = t.x < g.x ? -1 : 1;
    if (state.result === "goal") {
      state.ball = { x: end.x, y: end.y, r: 2.5, vx: 0, vy: 6 };
    } else if (state.result === "save") {
      state.ball = { x: end.x, y: end.y, r: 2.5, vx: side * 70, vy: 110 };
    } else {
      state.ball = { x: end.x, y: end.y, r: 2.5, vx: (t.x < 0.5 ? -1 : 1) * 60, vy: -30 };
    }

    const messages = {
      goal: read ? "Goal! It guessed right but you beat it anyway." : "Goal! The goalie dove the wrong way.",
      save: read ? "Saved. It read your shot perfectly." : "Saved. It recovered in time.",
      wide: "Wide. That one missed the net.",
    };
    brainStatus.textContent = messages[state.result] + " You shot " + ZONE_NAMES[state.shotZone] + ".";

    brain.learn(state.shotZone);
    sfx[state.result]();

    state.mode = "result";
    state.resultTimer = RESULT_TIME;
  }

  function nextShot() {
    state.shot += 1;
    if (state.shot >= SHOTS_PER_GAME) {
      gameOver();
    } else {
      startShot();
    }
  }

  function gameOver() {
    state.mode = "over";
    const best = loadBest();
    const isBest = state.goals > best;
    if (isBest) saveBest(state.goals);

    let verdict;
    if (state.goals >= 8) verdict = "Sniper. The goalie never figured you out.";
    else if (state.goals >= 5) verdict = "Solid. You kept the goalie guessing.";
    else verdict = "The goalie had your number. Mix up your shots.";

    overlayTitle.textContent = state.goals + " / " + SHOTS_PER_GAME + " goals";
    overlayText.textContent = verdict + " It read " + state.reads + " of your " + SHOTS_PER_GAME + " shots.";
    overlayBest.textContent = isBest ? "New best score!" : "Best: " + Math.max(best, state.goals) + " / " + SHOTS_PER_GAME;
    startBtn.textContent = "Play again";
    overlay.hidden = false;
    startBtn.focus({ preventScroll: true });
  }

  // ---- Update ------------------------------------------------------------
  function update(dt) {
    state.time += dt;
    const g = state.goalie;

    if (state.mode === "aiming") {
      let dx = 0;
      let dy = 0;
      if (keys.has("ArrowLeft") || keys.has("a")) dx -= 1;
      if (keys.has("ArrowRight") || keys.has("d")) dx += 1;
      if (keys.has("ArrowUp") || keys.has("w")) dy -= 1;
      if (keys.has("ArrowDown") || keys.has("s")) dy += 1;
      state.aim.x = clamp(state.aim.x + dx * AIM_SPEED * dt, AIM_MIN, AIM_MAX);
      state.aim.y = clamp(state.aim.y + dy * AIM_SPEED * dt, AIM_MIN, AIM_MAX);

      // Goalie shuffles in the crease while you aim.
      const sway = { x: 0.5 + Math.sin(state.time * 2.2) * 0.06, y: 0.55 };
      moveToward(g, sway, 0.6 * dt);

      state.clock -= dt;
      if (state.clock <= 0) shoot();
    } else if (state.mode === "flight") {
      state.elapsed += dt;
      if (state.elapsed < state.reactDelay) {
        moveToward(g, state.diveTo, DIVE_SPEED * dt);
      } else {
        const t = { x: clamp(state.target.x, 0, 1), y: clamp(state.target.y, 0, 1) };
        moveToward(g, t, REACT_SPEED * dt);
      }
      if (state.elapsed >= FLIGHT_TIME) resolveShot();
    } else if (state.mode === "result") {
      const b = state.ball;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (state.result === "save") b.vy += 200 * dt;
      if (state.result === "goal") b.vy *= 0.9;
      state.resultTimer -= dt;
      if (state.resultTimer <= 0) nextShot();
    }
  }

  // ---- Drawing -----------------------------------------------------------
  const field = document.createElement("canvas");
  field.width = W;
  field.height = H;
  drawField(field.getContext("2d"));

  function drawField(c) {
    // Stands / night sky
    c.fillStyle = COLORS.black;
    c.fillRect(0, 0, W, H);
    for (let i = 0; i < 260; i++) {
      const x = Math.floor(Math.random() * W);
      const y = Math.floor(Math.random() * 34);
      c.fillStyle = Math.random() < 0.08 ? "#5a1010" : "#1e1e1e";
      c.fillRect(x, y, 2, 2);
    }
    c.fillStyle = COLORS.red;
    c.fillRect(0, 36, W, 2);

    // Turf stripes
    for (let y = 38; y < H; y += 14) {
      c.fillStyle = ((y - 38) / 14) % 2 === 0 ? "#0f2416" : "#122b1a";
      c.fillRect(0, y, W, 14);
    }

    // Crease circle (pixel ellipse)
    c.fillStyle = "rgba(244,244,244,0.85)";
    const cx = 160;
    const cy = 168;
    for (let a = 0; a < Math.PI * 2; a += 0.01) {
      c.fillRect(Math.round(cx + Math.cos(a) * 96), Math.round(cy + Math.sin(a) * 26), 1, 1);
    }

    // Goal net
    c.fillStyle = "rgba(0,0,0,0.45)";
    c.fillRect(GOAL.x, GOAL.y, GOAL.w, GOAL.h);
    c.fillStyle = "rgba(244,244,244,0.22)";
    for (let x = GOAL.x + 6; x < GOAL.x + GOAL.w; x += 6) c.fillRect(x, GOAL.y, 1, GOAL.h);
    for (let y = GOAL.y + 6; y < GOAL.y + GOAL.h; y += 6) c.fillRect(GOAL.x, y, GOAL.w, 1);

    // Posts and crossbar (lacrosse-goal red)
    c.fillStyle = COLORS.red;
    c.fillRect(GOAL.x - 3, GOAL.y - 3, 3, GOAL.h + 3);
    c.fillRect(GOAL.x + GOAL.w, GOAL.y - 3, 3, GOAL.h + 3);
    c.fillRect(GOAL.x - 3, GOAL.y - 3, GOAL.w + 6, 3);
    c.fillStyle = "#a01010";
    c.fillRect(GOAL.x - 3, GOAL.y + GOAL.h, GOAL.w + 6, 2);
  }

  function rect(x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  }

  function drawGoalie() {
    const g = state.goalie;
    const p = toScreen(g);
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const f = g.facing;
    const stickHigh = g.y < 0.45;

    // Shadow
    rect(x - 10, y + 26, 20, 2, "rgba(0,0,0,0.5)");
    // Legs + cleats
    rect(x - 7, y + 6, 5, 16, "#d8d8d8");
    rect(x + 2, y + 6, 5, 16, "#d8d8d8");
    rect(x - 8, y + 22, 7, 3, COLORS.black);
    rect(x + 1, y + 22, 7, 3, COLORS.black);
    // Shorts
    rect(x - 8, y - 2, 16, 9, "#1c1c1c");
    // Jersey + number
    rect(x - 9, y - 20, 18, 19, COLORS.red);
    rect(x - 1, y - 16, 2, 10, COLORS.white);
    // Arms (gloves)
    rect(x - 13, y - 18, 4, 10, COLORS.red);
    rect(x + 9, y - 18, 4, 10, COLORS.red);
    rect(x - 13, y - 9, 4, 4, COLORS.black);
    rect(x + 9, y - 9, 4, 4, COLORS.black);
    // Helmet + facemask
    rect(x - 6, y - 31, 12, 11, COLORS.white);
    rect(x - 5, y - 25, 10, 4, "#2a2a2a");
    rect(x - 5, y - 23, 10, 1, COLORS.grey);
    rect(x - 6, y - 31, 12, 2, COLORS.red);

    // Stick: shaft from glove to a big goalie head
    const handX = f > 0 ? x + 11 : x - 11;
    const headX = f > 0 ? x + 14 : x - 28;
    const headY = stickHigh ? y - 44 : y - 6;
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(handX, y - 7);
    ctx.lineTo(headX + 7, stickHigh ? headY + 18 : headY + 2);
    ctx.stroke();
    rect(headX, headY, 14, 18, COLORS.white);
    rect(headX + 2, headY + 2, 10, 14, "#5a5a5a");
    for (let i = 0; i < 4; i++) rect(headX + 2, headY + 3 + i * 4, 10, 1, "#bdbdbd");
  }

  function drawBall(b) {
    rect(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2, "#f7f2dc");
    rect(b.x - b.r, b.y + b.r - 1, b.r * 2, 1, "#b9b29a");
  }

  function currentFlightBall() {
    const t = clamp(state.elapsed / FLIGHT_TIME, 0, 1);
    const end = toScreen(state.target);
    return {
      x: lerp(BALL_START.x, end.x, t),
      y: lerp(BALL_START.y, end.y, t) - Math.sin(Math.PI * t) * 16,
      r: lerp(5, 2.5, t),
    };
  }

  function drawCrosshair() {
    const p = toScreen(state.aim);
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const blink = state.clock < 1.5 && Math.floor(state.time * 8) % 2 === 0;
    const color = blink ? COLORS.white : COLORS.red;
    // Four corner brackets: dark outline first so it shows over the red jersey
    const brackets = (c, w) => {
      rect(x - 7, y - 7, 4 + w, 1 + w, c); rect(x - 7, y - 7, 1 + w, 4 + w, c);
      rect(x + 4, y - 7, 4 + w, 1 + w, c); rect(x + 7, y - 7, 1 + w, 4 + w, c);
      rect(x - 7, y + 7, 4 + w, 1 + w, c); rect(x - 7, y + 4, 1 + w, 4 + w, c);
      rect(x + 4, y + 7, 4 + w, 1 + w, c); rect(x + 7, y + 4, 1 + w, 4 + w, c);
      rect(x - 1, y - 1, 1 + w * 2, 1 + w * 2, c);
    };
    ctx.save();
    ctx.translate(-1, -1);
    brackets(COLORS.black, 2);
    ctx.restore();
    brackets(color, 0);
    rect(x, y, 1, 1, color);
  }

  function drawText(text, x, y, size, color, align) {
    ctx.font = size + 'px "Bebas Neue", Impact, sans-serif';
    ctx.textAlign = align || "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = COLORS.black;
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  function drawHud() {
    drawText("GOALS " + state.goals, 8, 6, 16, COLORS.white);
    const shotNum = Math.min(state.shot + 1, SHOTS_PER_GAME);
    drawText("SHOT " + shotNum + "/" + SHOTS_PER_GAME, W - 8, 6, 16, COLORS.white, "right");

    if (state.mode === "aiming") {
      const frac = clamp(state.clock / SHOT_CLOCK, 0, 1);
      rect(0, H - 4, W, 4, "#1a1a1a");
      rect(0, H - 4, Math.round(W * frac), 4, COLORS.red);
    }
  }

  function drawResult() {
    const labels = { goal: "GOAL!", save: "SAVED!", wide: "WIDE!" };
    const color = state.result === "goal" ? COLORS.red : COLORS.white;
    drawText(labels[state.result], W / 2, 92, 44, color, "center");
    drawText("GOALIE GUESSED " + ZONE_NAMES[state.guess].toUpperCase(), W / 2, 136, 14, COLORS.white, "center");
  }

  function draw() {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(field, 0, 0);

    // A ball in the net sits behind the goalie.
    if (state.mode === "result" && state.result === "goal") drawBall(state.ball);

    drawGoalie();

    if (state.mode === "flight") drawBall(currentFlightBall());
    if (state.mode === "result" && state.result !== "goal") drawBall(state.ball);
    if (state.mode === "aiming") drawCrosshair();
    if (state.mode !== "title") drawHud();
    if (state.mode === "result") drawResult();
  }

  // ---- Input -------------------------------------------------------------
  function aimFromPointer(e) {
    const r = canvas.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    state.aim.x = clamp((px - GOAL.x) / GOAL.w, AIM_MIN, AIM_MAX);
    state.aim.y = clamp((py - GOAL.y) / GOAL.h, AIM_MIN, AIM_MAX);
  }

  canvas.addEventListener("pointermove", (e) => {
    if (state.mode === "aiming" && e.pointerType === "mouse") aimFromPointer(e);
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (state.mode !== "aiming") return;
    e.preventDefault();
    aimFromPointer(e); // on touch, the tap point is the aim point
    shoot();
  });

  const GAME_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "Enter"];

  window.addEventListener("keydown", (e) => {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const playing = state.mode === "aiming" || state.mode === "flight" || state.mode === "result";

    if (playing && GAME_KEYS.includes(e.key)) e.preventDefault();
    if (playing) keys.add(key);

    if ((key === " " || key === "Enter") && state.mode === "aiming") shoot();
  });

  window.addEventListener("keyup", (e) => {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    keys.delete(key);
  });

  window.addEventListener("blur", () => keys.clear());

  startBtn.addEventListener("click", startGame);

  // ---- Main loop ---------------------------------------------------------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  overlayBest.textContent = loadBest() ? "Best: " + loadBest() + " / " + SHOTS_PER_GAME : "";
  hideBrain();
  requestAnimationFrame(frame);
})();
