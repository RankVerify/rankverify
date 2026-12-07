// Sends anyone who belongs in the app straight there:
// Discord sign-in returning to the old address, old Discord log links (#check-…),
// and the home-screen app saved before the app moved to /app/.
(function () {
  var h = location.hash, q = location.search;
  var signIn = /access_token=|error=|error_description=/.test(h) || /[?&](code|error)=/.test(q);
  var oldLink = /^#(check-|player-|mine|submit|rules|profile|checks|new|players|queue|log|policy)/.test(h);
  var homeScreen = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  if (signIn || oldLink || homeScreen) location.replace('app/' + q + h);
})();
