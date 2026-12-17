// The logo follows the mouse or finger: letters widen and the swirl tightens near the pointer, then spring back.
if (matchMedia('(prefers-reduced-motion:no-preference)').matches) for (const [n, logo] of document.querySelectorAll('.logo').entries()) {
  const rest = [150, 132, 100, 60, 30];
  // Everything is drawn 76 high and scaled to the logo's own size; the swirl's dark edge is half a pixel, and thinner on a small logo.
  const scale = 76 / logo.offsetHeight, edge = Math.min(.75, scale / 2);
  logo.insertAdjacentHTML('beforeend', `<svg class="live" viewBox="0 0 287 76" preserveAspectRatio="xMinYMin" aria-hidden="true"><defs>${[['live-swirl', 20.5, 55.5, '#008CE5', '#0042E4'], ['live-swirl-edge', 17, 59, '#2C71C5', '#051F95'], ['live-name', 0, 76, '#008CE5', '#0042E4']].map(([id, top, bottom, from, to]) => `<linearGradient id="${id}-${n}" x2="0" y1="${top}" y2="${bottom}" gradientUnits="userSpaceOnUse"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`).join('')}</defs><path stroke="url(#live-swirl-edge-${n})" stroke-width="7"/><path stroke="url(#live-swirl-${n})" stroke-width="${7 - 2 * edge}"/><text x="72.25" y="61" fill="url(#live-name-${n})">${[...'Peaam'].map((letter, i) => `<tspan style="font-stretch:${rest[i]}%">${letter}</tspan>`).join('')}</text></svg>`);
  const live = logo.lastChild, paths = live.querySelectorAll('path');
  let letters = [...live.querySelectorAll('tspan')];
  // Without SF Pro on the device, the picture shows the name and only the swirl moves.
  if (letters.at(-3).getComputedTextLength() === letters.at(-2).getComputedTextLength()) live.lastChild.remove(), letters = [];
  logo.firstElementChild.style.clipPath = `inset(0 0 0 ${letters.length ? 100 : 24}%)`;

  // The swirl's center line from its outer end inward, each point as distance and angle on a tilted, flattened circle.
  const x0 = 31, y0 = 39.5, flat = .66, cos = Math.cos(-.24), sin = Math.sin(-.24);
  const coil = [[46.8,55.5],[50.5,52.5],[53.9,49.1],[56.5,45.8],[58.6,41.7],[59.7,37],[59.3,32.3],[57.3,28.3],[54.1,24.9],[49.9,22.4],[45.7,21.1],[40.9,20.6],[36.2,20.6],[31.8,21],[27,22],[22.6,23.4],[18.4,25.3],[14.4,27.6],[10.7,30.3],[7.4,33.7],[4.9,37.6],[3.8,42.1],[4.5,46.7],[7.1,50.6],[10.8,53.3],[15,54.7],[19.7,55.4],[24.5,55.4],[28.8,54.6],[33.5,53.2],[37.7,51],[41.4,48.3],[44.2,44.7],[45.3,40.2],[43.8,35.9],[40.3,32.9],[35.9,31.6],[31.2,31.7],[26.7,32.7],[22.6,34.8],[19.4,38.2],[19,42.6],[22.7,45.2],[27.4,45.3],[31.1,42.7]].map(([x, y]) => {
    const along = (x - x0) * cos + (y - y0) * sin, across = ((y - y0) * cos - (x - x0) * sin) / flat;
    return [Math.hypot(along, across), Math.atan2(across, along)];
  });
  const draw = pull => {
    const points = coil.map(([far, angle], i) => {
      const inward = i / (coil.length - 1), tight = pull(inward), r = far * (1 - .1 * tight * (1 - .4 * inward));
      const along = r * Math.cos(angle - .36 * tight), across = r * Math.sin(angle - .36 * tight) * flat;
      return [x0 + along * cos - across * sin, y0 + along * sin + across * cos];
    });
    const at = i => points[Math.min(points.length - 1, Math.max(0, i))];
    const line = 'M' + points[0] + points.slice(1).map((to, i) => 'C' + [0, 1].map(k => at(i)[k] + (to[k] - at(i - 1)[k]) / 6) + ',' + [0, 1].map(k => to[k] - (at(i + 2)[k] - at(i)[k]) / 6) + ',' + to).join('');
    paths.forEach(path => path.setAttribute('d', line));
  };
  draw(() => 0);

  // Letter widths and swirl tightness follow springs: firm under the pointer, loose after it leaves.
  const still = { widths: rest, tight: 0 }, widths = rest.map(at => ({ at, speed: 0 })), swirl = { at: 0, speed: 0 };
  const spring = (it, goal, firm, time) => {
    for (let i = 0; i < 4; i++) {
      it.speed += ((firm ? 420 : 177) * (goal - it.at) - (firm ? 36 : 9.2) * it.speed) * time / 4;
      it.at += it.speed * time / 4;
    }
  };
  let goal = still, last = 0, trail = [];
  const move = now => {
    const time = Math.min(.032, (now - last) / 1000);
    last = now;
    widths.forEach((width, i) => spring(width, goal.widths[i], goal.follow, time));
    spring(swirl, goal.tight, goal !== still, time);
    letters.forEach((letter, i) => letter.style.fontStretch = `${Math.min(150, Math.max(30, widths[i].at))}%`);
    // The swirl's inner end follows the outer one .3 seconds later.
    trail = [[now, swirl.at], ...trail.filter(([then]) => now - then < 350)];
    draw(inward => (trail.find(([then]) => now - then >= 300 * inward) ?? trail.at(-1))[1]);
    const moving = widths.some((width, i) => Math.abs(width.at - goal.widths[i]) + Math.abs(width.speed) > .2) || trail.some(([, tight]) => Math.abs(tight - goal.tight) > .002);
    if (moving) requestAnimationFrame(move);
    else last = 0;
  };
  const aim = to => {
    goal = to;
    if (!last) last = document.timeline.currentTime, trail = [[last, swirl.at]], requestAnimationFrame(move);
  };
  const follow = e => {
    const x = (e.x - logo.getBoundingClientRect().x) * scale, at = Math.min(4, Math.max(0, (x - 72) / 213 * 5 - .5));
    aim(x < 68 ? { widths: rest.map(width => Math.max(30, width * .85)), tight: 1.1 }
      : { widths: rest.map((_, i) => 30 + 120 * Math.cos(Math.min(Math.abs(i - at) / 3, 1) * Math.PI / 2) ** 2), tight: .95 * (1 - at / 4), follow: true });
  };
  logo.addEventListener('pointerdown', follow);
  logo.addEventListener('pointermove', follow);
  logo.addEventListener('pointerleave', () => aim(still));

  // Pulling the page past either end winds the logo up, more with distance; releasing springs it back.
  let pull = 0;
  addEventListener('scroll', () => {
    const before = pull;
    pull = Math.max(0, -scrollY, scrollY + innerHeight - document.documentElement.scrollHeight);
    const far = Math.min(1, pull / 120);
    if (pull > before) aim({ widths: rest.map(width => Math.max(30, width * (1 - .4 * far))), tight: 1.2 * far, follow: true });
    else if (before) aim(still);
  });
}
