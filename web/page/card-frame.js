'use strict';

// wrapped-card.html inside the web app is a hidden frame of the app's own
// page (see web/slides.js), not a window of its own: it asks for the year's
// Wrapped through the page that made it.
window.eclipse = window.parent.eclipse;
