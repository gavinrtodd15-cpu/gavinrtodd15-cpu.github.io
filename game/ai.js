/*
 * GoalieBrain: the AI behind the goalie.
 *
 * The net is split into 6 zones:
 *   0 top left | 1 top middle | 2 top right
 *   3 low left | 4 low middle | 5 low right
 *
 * The brain learns from every shot with two simple models:
 *   1. Frequency model: how often you shoot at each zone.
 *   2. Pattern model (a first-order Markov chain): which zone you
 *      shoot at next, given the zone you shot at last time.
 * Both models decay older shots so the goalie adapts when you change style.
 * Before a shot, the two are blended into one probability per zone and
 * the goalie dives toward the most likely zone (with a little randomness
 * so it can't be gamed perfectly).
 */
(function () {
  "use strict";

  const ZONES = 6;
  const DECAY = 0.85;   // how quickly old shots are forgotten
  const PRIOR = 0.5;    // starting belief in every zone (keeps early guesses spread out)

  function normalize(values) {
    const total = values.reduce((sum, v) => sum + v, 0);
    return values.map((v) => v / total);
  }

  class GoalieBrain {
    constructor() {
      this.reset();
    }

    reset() {
      this.freq = new Array(ZONES).fill(PRIOR);
      this.trans = Array.from({ length: ZONES }, () => new Array(ZONES).fill(PRIOR));
      this.last = null;
      this.shots = 0;
    }

    // Probability (0-1) that the next shot goes to each zone.
    probabilities() {
      const freq = normalize(this.freq);
      if (this.last === null) return freq;

      // Trust the pattern model more once it has seen a few shots.
      const patternWeight = Math.min(0.6, this.shots * 0.1);
      const pattern = normalize(this.trans[this.last]);
      return freq.map((p, i) => (1 - patternWeight) * p + patternWeight * pattern[i]);
    }

    // Pick a zone to dive toward. `explore` is the chance of a random-weighted guess.
    guess(explore) {
      const probs = this.probabilities();

      if (Math.random() < explore) {
        let roll = Math.random();
        for (let i = 0; i < ZONES; i++) {
          roll -= probs[i];
          if (roll <= 0) return i;
        }
        return ZONES - 1;
      }

      const best = Math.max(...probs);
      const ties = probs.map((p, i) => (p >= best - 1e-9 ? i : -1)).filter((i) => i >= 0);
      return ties[Math.floor(Math.random() * ties.length)];
    }

    // Learn from where the shot actually went.
    learn(zone) {
      for (let i = 0; i < ZONES; i++) this.freq[i] *= DECAY;
      this.freq[zone] += 1;

      if (this.last !== null) {
        const row = this.trans[this.last];
        for (let i = 0; i < ZONES; i++) row[i] *= DECAY;
        row[zone] += 1;
      }

      this.last = zone;
      this.shots += 1;
    }
  }

  window.GoalieBrain = GoalieBrain;
})();
