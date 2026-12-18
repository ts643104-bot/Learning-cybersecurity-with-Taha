const isAcademyRoute = /^\/(courses|checkout|admin|learn)(\/|$)/.test(window.location.pathname);

document.body.classList.add("site-auth-checking");

if (isAcademyRoute) {
  document.body.classList.add("react-route");
}

Promise.all([
  import("react"),
  import("react-dom/client"),
  import("./App"),
  import("./academy.css")
]).then(([React, ReactDOM, { default: App }]) => {
  ReactDOM.createRoot(document.getElementById("academy-root"))
    .render(React.createElement(React.StrictMode, null, React.createElement(App)));
});
