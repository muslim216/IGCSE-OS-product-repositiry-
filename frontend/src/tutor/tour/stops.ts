/* What the tour shows and says. Everything here is invented and labelled as a
   sample on screen; nothing is read from or written to the tutor's own account.
   Say only what the app does today: a stop that promises more is a bug. */

export interface Stop {
  /** Where this lives, as the menu or the class's tabs name it. */
  place: string;
  inClass: boolean;
  boxTitle: string;
  boxNote: string;
  rows: [title: string, detail: string, value: string][];
  flow: string[];
  title: string;
  text: string;
}

export const SAMPLE_CLASS = "Year 10 Chemistry";
export const SAMPLE_META = "Mondays and Wednesdays, 17:00 · 6 students";

export const STOPS: Stop[] = [
  {
    place: "Today",
    inClass: false,
    boxTitle: "Needs you",
    boxNote: "2 things",
    rows: [
      ["Lesson 2 homework", "Nour Hassan · marks to check", "Open"],
      ["How did Wednesday's lesson go?", "Energetics", "Record"],
    ],
    flow: ["Your lessons", "Answers to check", "All done"],
    title: "Today is where you start",
    text: "Each morning it lists your lessons, the work to check and anything that needs you. When the list is empty, you're done.",
  },
  {
    place: "Students",
    inClass: false,
    boxTitle: "Everyone you teach",
    boxNote: "All groups",
    rows: [
      ["Nour Hassan", "Year 10 Chemistry", "78%"],
      ["Adam Tarek", "Year 10 Chemistry", "64%"],
      ["Sara Ibrahim", "Year 10 Chemistry", "81%"],
    ],
    flow: ["Marks", "Hard topics", "Your notes", "Parent"],
    title: "Every student, in one list",
    text: "Open anyone to see their marks, the topics they find hard, your notes and who their parent is.",
  },
  {
    place: "Plan",
    inClass: true,
    boxTitle: "This week and next",
    boxNote: "Chapter 5: Energetics",
    rows: [
      ["Mon 23 Nov", "17:00 to 18:30 · Energetics", "Lesson"],
      ["Wed 25 Nov", "17:00 to 18:30 · Energetics", "Lesson"],
      ["21 Dec to 3 Jan", "Winter break", "No lessons"],
    ],
    flow: ["Chapters", "Lessons", "Holidays", "Exam"],
    title: "The plan holds the year together",
    text: "Chapters and lessons, week by week, up to the exam. Cancel a lesson and the ones after it move for you.",
  },
  {
    place: "Homework",
    inClass: true,
    boxTitle: "Homework",
    boxNote: "Set by you",
    rows: [
      ["Lesson 2 homework", "Your questions and your mark scheme", "5 of 6 in"],
      ["Lesson 1 homework", "Checked and back with students", "6 of 6 in"],
    ],
    flow: ["You set it", "They hand in photos", "Avora marks", "You check"],
    title: "You set the homework. Avora marks it.",
    text: "You choose the questions and the mark scheme. Avora never sets homework on its own. Students hand in photos, Avora marks every answer, and you check before any mark goes back.",
  },
  {
    place: "Tests",
    inClass: true,
    boxTitle: "Tests and mocks",
    boxNote: "Two ways",
    rows: [
      ["Chapter 2 test", "Marks you typed in", "6 scores"],
      ["January mock", "Uploaded, and marked like homework", "40 marks"],
    ],
    flow: ["Type in marks", "Or upload a mock", "Both count"],
    title: "Tests count too",
    text: "Type in the marks from a test on paper, or upload a mock and Avora marks it the way it marks homework.",
  },
  {
    place: "Past papers",
    inClass: true,
    boxTitle: "Past papers",
    boxNote: "Chosen by you",
    rows: [
      ["Paper 4, May/June 2023", "12 questions", "80 marks"],
      ["Paper 2, May/June 2023", "40 questions", "40 marks"],
    ],
    flow: ["You add the paper", "They sit it", "Avora marks", "You check"],
    title: "Exam practice, from papers you pick",
    text: "Add a paper once and every student taking the subject can sit it. Avora marks it question by question, and you check.",
  },
  {
    place: "Results",
    inClass: true,
    boxTitle: "How the class is doing",
    boxNote: "From checked marks only",
    rows: [
      ["Predicted grade", "From your own grade boundaries", "B"],
      ["Weakest topic", "Reading graphs · 3 students", "44%"],
      ["Class summary", "A short note on where the class is heading", "Note"],
    ],
    flow: ["Topics", "Direction", "Predicted grade", "Summary"],
    title: "A full report, not just marks",
    text: "For the class and for every student: how they're doing by topic, whether they're going up or down, a predicted grade from your boundaries, and a short note on where they're heading.",
  },
  {
    place: "Library",
    inClass: false,
    boxTitle: "Your material",
    boxNote: "Used by every class",
    rows: [
      ["Energetics A", "Questions, with the mark scheme", "Chapter 5"],
      ["Energetics slides", "Shared with Year 10 Chemistry", "File"],
    ],
    flow: ["Upload once", "Use in any class"],
    title: "Upload once, use everywhere",
    text: "Your question papers, mark schemes and class files live here, ready to use again.",
  },
  {
    place: "Subjects",
    inClass: false,
    boxTitle: "How you mark",
    boxNote: "Avora follows these",
    rows: [
      ["Syllabus", "12 chapters, 64 topics", "Set"],
      ["Grade boundaries", "A* from 82%", "Set"],
      ["Marking rules", "Units needed for the final mark", "Set"],
    ],
    flow: ["Syllabus", "Boundaries", "Marking rules"],
    title: "Your rules, every time",
    text: "Your syllabus, grade boundaries and marking rules, which Avora works from when it marks.",
  },
];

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
