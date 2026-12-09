const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
$$('[data-zh]').forEach((el) => (el.dataset.en = el.innerHTML));
function setLang(l) {
  document.documentElement.lang = l;
  $$('[data-zh]').forEach((el) => (el.innerHTML = l === 'zh' ? el.dataset.zh : el.dataset.en));
  $$('img[data-shot]').forEach((i) => (i.src = `assets/${l}/${i.dataset.shot}.png`));
  try { localStorage.setItem('lang', l); } catch {}
  document.documentElement.dataset.lang = l;
  const cn = document.getElementById('capnow'), on = document.querySelector('#caps li.on span'); if (cn && on) cn.innerHTML = on.innerHTML;
}
const urlLang = new URLSearchParams(location.search).get('lang');
const savedLang = (() => { try { return localStorage.getItem('lang'); } catch { return null; } })();
setLang(['en', 'zh'].includes(urlLang) ? urlLang : savedLang || (navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en'));
$('#lang').onclick = () => setLang(document.documentElement.lang === 'zh' ? 'en' : 'zh');

// hero window fits narrow screens
const vw = () => document.documentElement.clientWidth;
const narrow = () => innerWidth <= 980;
const portrait = () => vw() <= 700;
const fitStage = () => { const pt = portrait(); $('#stage').classList.toggle('portrait', pt); $('#stagewrap').classList.toggle('portrait', pt); if (pt) { $('#stagewrap').style.setProperty('--s', Math.min(1.6, (vw() - 36) / 356)); return; } const k = narrow() ? Math.min(1, (vw() - 36) / 740) : Math.min(1, (innerHeight - 120) / 470, (innerWidth - 470) / 740); $('#stagewrap').style.setProperty('--s', Math.max(.38, k)); };
addEventListener('resize', fitStage); fitStage();
// story: the step follows the scroll
const story = $('#team'), stage = $('#stage'), caps = $$('#caps li');
let step = -1, timers = [];
const show = (s) => {
  if (s === step) return; if (step >= 0) stage.classList.add('played'); step = s; timers.forEach(clearTimeout); timers = [];
  stage.dataset.step = s; caps.forEach((c, i) => c.classList.toggle('on', i === s)); $('#capnow').innerHTML = caps[s].querySelector('span').innerHTML;
  stage.classList.remove('fail', 'fixed');
  if (s >= 1) stage.dataset.cli = 'mix';
  if (s === 2 && narrow()) stage.classList.add('fixed'); // a phone shows where it ended, not the failure first
  else if (s === 2) { timers.push(setTimeout(() => stage.classList.add('fail'), 900), setTimeout(() => { stage.classList.remove('fail'); stage.classList.add('fixed'); }, 2600)); }
  if (s === 3) stage.classList.add('fixed');
};
const onScroll = () => { if (narrow()) return; const r = story.getBoundingClientRect(); if (r.top > innerHeight * 0.45 && step < 0) return; const p = Math.min(0.999, Math.max(0, -r.top / (r.height - innerHeight))); show(Math.floor(p * 4)); };
addEventListener('scroll', onScroll, { passive: true }); onScroll();
// on a phone the steps play by themselves while the story is in view; a tap picks one
let cyc;
const cycle = () => { clearInterval(cyc); cyc = setInterval(() => show((step + 1) % 4), 6000); };
new IntersectionObserver((es) => es.forEach((e) => { if (!narrow()) return; if (e.isIntersecting) { if (step < 0) show(0); cycle(); } else clearInterval(cyc); }), { threshold: 0.4 }).observe($('#stagewrap'));
caps.forEach((c) => (c.onclick = () => { if (narrow()) { show(+c.dataset.i); cycle(); return; } const r = story.getBoundingClientRect(); scrollTo({ top: scrollY + r.top + (+c.dataset.i + 0.5) / 4 * (r.height - innerHeight), behavior: 'smooth' }); }));
// one CLI or mixed: flips by itself in the first step, or by hand
let auto = setInterval(() => { if (step === 0) setCli(stage.dataset.cli === 'one' ? 'mix' : 'one'); }, 2600);
const setCli = (c) => { stage.dataset.cli = c; $$('.switch button').forEach((b) => b.classList.toggle('on', b.dataset.cli === c)); };
$$('.switch button').forEach((b) => (b.onclick = () => { clearInterval(auto); setCli(b.dataset.cli); }));
setCli('one');

// the typed line under the headline
(() => {
  const LINES = {"en": ["Run your agents as one team.", "Tell the lead. It hires and hands out the work.", "Agents on your Mac and your servers, together.", "Close the laptop. The team keeps going."], "zh": ["让多个 Agent 组成一个团队。", "告诉负责人目标，它负责组队和分工。", "Mac 与服务器上的 Agent 协同工作。", "合上电脑，团队仍在推进。"]}; const el = $('#typed'); let li = 0, timer;
  const run = () => { clearTimeout(timer); const t = [...LINES[document.documentElement.lang === 'zh' ? 'zh' : 'en'][li]]; let n = 0;
    const type = () => { el.textContent = t.slice(0, ++n).join(''); if (n < t.length) timer = setTimeout(type, document.documentElement.lang === 'zh' ? 85 : 42); else timer = setTimeout(erase, 2200); };
    const erase = () => { el.textContent = t.slice(0, --n).join(''); if (n > 0) timer = setTimeout(erase, 22); else { li = (li + 1) % 4; timer = setTimeout(run, 300); } };
    type(); };
  run(); $('#lang').addEventListener('click', () => { li = 0; setTimeout(run, 0); });
})();
// the hero: you tell the lead, it brings in agents, the tree grows; a question goes to the lead first; it passes your word to everyone
(() => {
  const roots = [$('#hw'), $('#hwp')], INP = JSON.parse($('#hw').dataset.inp); let ts = [], tt;
  const ph = () => (document.documentElement.lang === 'zh' ? '给小赵发消息…' : 'Message Henry…');
  const on = (k) => roots.forEach((r) => r.querySelectorAll(`[data-in="${k}"]`).forEach((e) => e.classList.add('on')));
  const off = (k) => roots.forEach((r) => r.querySelectorAll(`[data-in="${k}"]`).forEach((e) => e.classList.remove('on')));
  const cls = (sel, c, v) => roots.forEach((r) => r.querySelectorAll(sel).forEach((e) => e.classList.toggle(c, v)));
  const type = (k) => { const zh = document.documentElement.lang === 'zh', t = [...INP[k][zh ? 1 : 0]]; let n = 0; roots.forEach((r) => r.classList.add('typing'));
    clearInterval(tt); tt = setInterval(() => { n++; roots.forEach((r) => (r.querySelector('.hin').textContent = t.slice(0, n).join(''))); if (n >= t.length) clearInterval(tt); }, zh ? 70 : 32); };
  const send = (k) => { clearInterval(tt); roots.forEach((r) => { r.classList.remove('typing'); r.querySelector('.hin').textContent = ''; }); on(k); };
  const reply = (k, at) => { at(() => on('dots'), 0); at(() => { off('dots'); on(k); }, 700); };
  const reset = () => { ts.forEach(clearTimeout); ts = []; clearInterval(tt); roots.forEach((r) => { r.querySelectorAll('[data-in]').forEach((e) => e.classList.remove('on')); r.classList.remove('typing', 'say'); r.querySelectorAll('.hin').forEach((e) => { e.textContent = ''; e.dataset.ph = ph(); }); });
    cls('.n2', 'asking', false); cls('.got', 'on', false); cls('.n0', 'moreruns', false); };
  const play = () => {
    reset(); const at = (f, t) => ts.push(setTimeout(f, t)); let t = 700;
    at(() => type('u1'), t); t += 2700; at(() => send('u1'), t); t += 500;
    reply('c1', (f, d) => at(f, t + d)); t += 1100;
    ['a0', 'a1', 'a2'].forEach((k, i) => at(() => on(k), t + i * 450)); t += 1800;
    reply('c2', (f, d) => at(f, t + d)); t += 1100;
    ['m0', 'm1', 'm2', 'm3'].forEach((k, i) => at(() => on(k), t + i * 350)); t += 2200;
    at(() => cls('.n2', 'asking', true), t); t += 1600;
    reply('c3', (f, d) => at(f, t + d)); t += 900; at(() => { cls('.n2', 'asking', false); cls('.n0', 'moreruns', true); }, t); t += 1800;
    at(() => type('u2'), t); t += 2000; at(() => send('u2'), t); t += 500;
    reply('c4', (f, d) => at(f, t + d)); t += 800;
    at(() => roots.forEach((r) => r.classList.add('say')), t);
    ['.n0 .got', '.n1 .got', '.n2 .got'].forEach((sel, i) => at(() => cls(sel, 'on', true), t + 700 + i * 300)); t += 4200;
    at(play, t);
  };
  play(); $('#lang').addEventListener('click', () => setTimeout(play, 0));
})();
// hero window fits the room
const fit = () => { const room = $('.herostage').clientWidth - (innerWidth <= 760 ? 28 : 96); $('#appwrap').style.setProperty('--k', Math.min(1, room / 1079)); };
addEventListener('resize', fit); fit();

// GitHub stars: fetched from the API when the page opens, kept for an hour so repeat visits don't hit the rate limit
(async () => {
  const el = $('#stars b'); if (!el) return;
  const show = (n) => { el.textContent = n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n); el.closest('.navgh').classList.add('has-n'); };
  let cached; try { cached = JSON.parse(localStorage.getItem('gh-stars') || 'null'); } catch {}
  if (cached) show(cached.n);
  if (cached && Date.now() - cached.t < 3600e3) return;
  try {
    const r = await fetch('https://api.github.com/repos/Flitternie/agent-workspace', { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) return;
    const n = (await r.json()).stargazers_count;
    if (typeof n !== 'number') return;
    show(n); try { localStorage.setItem('gh-stars', JSON.stringify({ n, t: Date.now() })); } catch {}
  } catch {}
})();

// The nav is see-through over the hero; its backdrop and line show once the page is scrolled
(() => {
  const nav = $('nav.top'); if (!nav) return;
  const on = () => nav.classList.toggle('scrolled', scrollY > 8);
  addEventListener('scroll', on, { passive: true }); on();
})();
