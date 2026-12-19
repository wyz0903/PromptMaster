'use strict';

(() => {
  const ball = document.getElementById('ball');
  let dragging = false;

  function pop() {
    ball.classList.remove('is-pop');
    void ball.offsetWidth;
    ball.classList.add('is-pop');
  }

  function endDrag(event, activate) {
    if (!dragging) return;
    dragging = false;
    if (event && ball.hasPointerCapture(event.pointerId)) ball.releasePointerCapture(event.pointerId);
    window.pm.ballDragEnd(activate);
  }

  ball.addEventListener('click', event => {
    if (event.detail === 0) window.pm.ballOpen();
  });
  ball.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    ball.setPointerCapture(event.pointerId);
    window.pm.ballDragStart();
  });

  window.addEventListener('pointerup', (event) => endDrag(event, true));
  window.addEventListener('pointercancel', (event) => endDrag(event, false));
  window.addEventListener('blur', () => endDrag(null, false));

  ball.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    window.pm.ballMenu();
  });

  window.pm.onBallPop(pop);
  window.pm.onTheme((payload) => {
    if (payload && (payload.theme === 'dark' || payload.theme === 'light')) {
      document.documentElement.dataset.theme = payload.theme;
    }
  });
  window.pm.meta().then((meta) => {
    if (meta && (meta.resolvedTheme === 'dark' || meta.resolvedTheme === 'light')) {
      document.documentElement.dataset.theme = meta.resolvedTheme;
    }
  }).catch(() => {});
  requestAnimationFrame(pop);
})();
