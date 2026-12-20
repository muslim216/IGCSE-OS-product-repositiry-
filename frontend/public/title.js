// The page ships with the landing page's title so a search result and a shared
// link read well. Every other address starts as plain "avora" until its own page
// names the tab. A file of its own because the site's security policy allows no
// inline script.
if (location.pathname !== "/") document.title = "avora";
