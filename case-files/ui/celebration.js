// Short-lived celebration effects for the accusation payoff moment: a
// confetti burst and a fanfare for a correct case, a gentler two-note
// acknowledgment for a miss. No external assets — confetti is plain DOM
// elements, sound comes from the synthesized SFX layer.

import { play } from "./sfx.js";

const CONFETTI_COLORS = ["#a3301f", "#c9a24a", "#e8c468", "#fffaf0", "#b98a58", "#6fa582"];

function spawnConfetti(count = 65) {
  const overlay = document.createElement("div");
  overlay.className = "confetti-overlay";
  document.body.appendChild(overlay);

  for (let i = 0; i < count; i++) {
    const piece = document.createElement("div");
    // Roughly a third circles, the rest paper squares/strips.
    piece.className = Math.random() < 0.35 ? "confetti-piece confetti-round" : "confetti-piece";
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)];
    piece.style.setProperty("--rot", `${Math.random() * 360}deg`);
    piece.style.animationDelay = `${Math.random() * 0.6}s`;
    piece.style.animationDuration = `${1.6 + Math.random() * 1.6}s`;
    overlay.appendChild(piece);
  }

  setTimeout(() => overlay.remove(), 4000);
}

/** Case solved: confetti + fanfare. */
export function celebrateSuccess() {
  spawnConfetti();
  play("win");
}

/** Wrong accusation: no confetti, just a soft "that's okay" tone —
 * deliberately not harsh or buzzer-like, matching the game's no-penalty tone. */
export function acknowledgeMiss() {
  play("miss");
}
