/* Small DOM helpers shared by the UI modules. */
(function (app) {
  'use strict';

  function createElement(tagName, className, textContent) {
    const element = document.createElement(tagName);
    if (className) {
      element.className = className;
    }
    if (textContent !== undefined) {
      element.textContent = textContent; // textContent keeps file names from being parsed as HTML
    }
    return element;
  }

  /** Re-triggers a CSS animation that is driven by a class name. */
  function restartAnimation(element, className) {
    element.classList.remove(className);
    void element.offsetWidth; // force reflow so the animation starts again
    element.classList.add(className);
  }

  function setIcon(element, iconName) {
    element.innerHTML = app.icons[iconName];
  }

  app.dom = { createElement, restartAnimation, setIcon };
})(window.MusicPlayer = window.MusicPlayer || {});
