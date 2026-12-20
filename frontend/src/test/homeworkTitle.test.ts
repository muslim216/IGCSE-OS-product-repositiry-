import { expect, test } from "vitest";
import { suggestTitle } from "../lib/homeworkTitle";

test.each([
  ["CH-01-HW-Q copy.pdf", "CH 01 HW Q"],
  ["bonding_questions_v2.pdf", "bonding questions v2"],
  ["Bonding - homework (1).pdf", "Bonding - homework"],
  ["Paper 1 2023-2024 copy 2.PDF", "Paper 1 2023-2024"],
  ["4CH1 June 2023 Paper 1.pdf", "4CH1 June 2023 Paper 1"],
  ["الكيمياء_١.pdf", "الكيمياء ١"],
  ["Chapter 2.5 notes", "Chapter 2.5 notes"],
  ["Algebra.Quiz1.pdf", "Algebra.Quiz1"],
  ["Scan of chapter 2.pdf", "Scan of chapter 2"],
])("%s suggests %s", (name, title) => {
  expect(suggestTitle(name)).toBe(title);
});

test.each([
  "IMG_4021.HEIC",
  "scan0001.pdf",
  "Screenshot 2026-12-20 at 10.30.15.png",
  "IMG-20240101-WA0001.jpg",
  "12345.pdf",
  "١٢٣.pdf",
  "---.pdf",
])("%s says nothing about the paper, so nothing is suggested", (name) =>
  expect(suggestTitle(name)).toBe(""),
);
