import "@testing-library/jest-dom/vitest";

// jsdom has no layout to scroll and reports every call as an error.
window.scrollTo = () => {};

// jsdom has no blob URLs, which the small pictures of chosen photos use.
URL.createObjectURL ??= () => "blob:photo";
URL.revokeObjectURL ??= () => {};
