import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ signIn: vi.fn() }) }));

import TutorSignupPage from "../auth/TutorSignupPage";

test("sign-up gives the beta price and never says free", () => {
  // The owner's price, 22 December 2026. The front page says the same.
  const { container } = render(
    <MemoryRouter>
      <TutorSignupPage />
    </MemoryRouter>,
  );
  expect(screen.getByText(/^The beta is \$20\./)).toBeTruthy();
  expect(container.textContent).not.toMatch(/\bfree\b/i);
});
