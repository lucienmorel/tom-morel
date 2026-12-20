// Menu burger (petits écrans). Chargé dans <head> : la classe « js » est posée
// avant l'affichage, donc le menu est replié d'emblée, sans clignotement.
// Sans JavaScript, la navigation reste affichée en entier.
document.documentElement.classList.add('js');

document.addEventListener('DOMContentLoaded', () => {
  const btn = document.querySelector('.burger');
  const nav = document.getElementById('nav-main');
  if (!btn || !nav) return;
  const header = btn.closest('header');
  const mq = window.matchMedia('(max-width: 860px)');
  btn.hidden = false;

  const set = open => {
    header.classList.toggle('nav-open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.querySelector('.burger-label').textContent = open ? 'Fermer' : 'Menu';
  };
  set(false);

  btn.addEventListener('click', () => set(btn.getAttribute('aria-expanded') !== 'true'));

  // Échap referme et rend la main au bouton
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && header.classList.contains('nav-open')) { set(false); btn.focus(); }
  });

  // Un toucher hors de l'en-tête referme
  document.addEventListener('click', ev => {
    if (header.classList.contains('nav-open') && !header.contains(ev.target)) set(false);
  });

  // Retour au grand écran : on repart menu fermé
  const reset = () => { if (!mq.matches) set(false); };
  if (mq.addEventListener) mq.addEventListener('change', reset); else mq.addListener(reset);
});
