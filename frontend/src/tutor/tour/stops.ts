/* What the tour shows and says. Everything here is invented and labelled as a
   sample on screen; nothing is read from or written to the tutor's own account.
   Say only what the app does today: a stop that promises more is a bug. The words are in stops.json. */

import stops from "./stops.json";

export interface Stop {
  /** Where this lives, as the menu or the class's tabs name it. */
  place: string;
  inClass: boolean;
  boxTitle: string;
  boxNote: string;
  rows: { title: string; detail: string; value: string }[];
  flow: string[];
  title: string;
  text: string;
}

export const SAMPLE_CLASS = "Year 10 Chemistry";
export const SAMPLE_META = "Mondays and Wednesdays, 17:00 · 6 students";

export const STOPS: Stop[] = stops;

/** The closing piece: one turn of the loop, a caption for each part. */
export const LOOP: { name: string; caption: string }[] = [
  { name: "Plan", caption: "It starts with your plan: what you teach, and when." },
  { name: "Lesson", caption: "After each lesson, Avora knows which topics were covered." },
  {
    name: "Homework",
    caption:
      "You set the homework, from your own questions and mark scheme. Avora never sets it for you.",
  },
  {
    name: "Marking",
    caption:
      "Students hand in photos. Avora marks every answer, and you check before anything goes back.",
  },
  {
    name: "Report",
    caption:
      "Every checked mark builds a full report: topics, direction, a predicted grade and a short note.",
  },
  {
    name: "Parents",
    caption: "Parents get a short weekly update, written from the same marks.",
  },
];
