import "@testing-library/jest-dom/vitest";

// jsdom has no layout to scroll and reports every call as an error.
window.scrollTo = () => {};
