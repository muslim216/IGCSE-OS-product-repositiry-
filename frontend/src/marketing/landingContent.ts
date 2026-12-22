/* The words and sample data of the landing page (T-097). Every claim has to be
   true of the product as built. The names, classes, dates and scores are made
   up, and the page's footer says so. */

/** The six rings, in ring order (outermost first). */
export const RINGS = [
  { name: "Classes", note: "A record for each student" },
  { name: "Lessons", note: "Planned and scheduled" },
  { name: "Homework", note: "Handed in by phone" },
  { name: "Past papers", note: "With your mocks" },
  { name: "Readiness", note: "Topic by topic" },
  { name: "Parents", note: "A short weekly update" },
];
/** The centre of the rings, in the same numbering as RINGS. */
export const PLAN = RINGS.length;

export const PARTS = [
  {
    title: "Classes",
    body: "Students join with a code, and each one gets their own record.",
  },
  {
    title: "Lessons",
    body: "Each one comes from your plan. Take attendance as you teach.",
  },
  {
    title: "Homework",
    body: "Set it for the whole class and collect it from students' phones.",
  },
  {
    title: "Past papers and mocks",
    body: "Keep every result together, with grades from boundaries you set.",
  },
  {
    title: "Exam readiness",
    body: "See who is ready and who needs help, topic by topic.",
  },
  {
    title: "Parents",
    body: "Each parent gets a short update about their own child every week.",
  },
];

const DAYS = ["Mon 11 Jan", "Thu 14 Jan", "Mon 18 Jan", "Thu 21 Jan", "Mon 25 Jan"];
const TAUGHT = [
  "Acids and bases",
  "Acids and bases",
  "Rates of reaction",
  "Rates of reaction",
  "Energetics",
];

/** The sample plan. Cancelling its second lesson moves every later one along. */
export function sampleLessons(cancelled: boolean): { day: string; topic: string | null }[] {
  return DAYS.map((day, i) => {
    if (!cancelled || i === 0) return { day, topic: TAUGHT[i] };
    return { day, topic: i === 1 ? null : TAUGHT[i - 1] };
  });
}

export const TOPICS = ["Bonding", "Rates of reaction", "Acids and bases", "Energetics"];

/** Scores in TOPICS order. `null` is no work yet, which is never drawn as a zero. */
export const STUDENTS: { name: string; scores: (number | null)[] }[] = [
  { name: "Amira", scores: [82, 70, 64, null] },
  { name: "Omar", scores: [74, 48, 36, null] },
  { name: "Layla", scores: [88, 79, 71, 62] },
  { name: "Yusuf", scores: [52, 38, 30, null] },
  { name: "Hana", scores: [79, 66, 58, 55] },
  { name: "Karim", scores: [61, 44, 49, null] },
  { name: "Sara", scores: [90, 84, 77, 78] },
  { name: "Zain", scores: [66, 56, 42, null] },
];

export const NEEDS_HELP = "Needs help";

export function readinessWord(score: number | null) {
  if (score === null) return "No work yet";
  if (score >= 75) return "Ready";
  return score >= 50 ? "Getting there" : NEEDS_HELP;
}

export function topicSummary(topic: number) {
  const name = TOPICS[topic];
  const scores = STUDENTS.map((s) => s.scores[topic]);
  const waiting = scores.filter((s) => s === null).length;
  if (waiting) return `${waiting} students have not started ${name} yet.`;
  const help = scores.filter((s) => readinessWord(s) === NEEDS_HELP).length;
  if (!help) return `Nobody needs extra help with ${name} right now.`;
  return `${help} students need help with ${name} before the next lesson.`;
}

export const VIEWS = [
  {
    who: "You",
    rows: [
      ["Today", "Year 10 at 5, Year 11 at 6:30"],
      ["Next lesson", "Acids and bases"],
      ["Needs help", "Omar, Yusuf, Karim and Zain"],
      ["Parent updates", "Go out every Sunday"],
    ],
  },
  {
    who: "Your student",
    rows: [
      ["Homework", "Due on Thursday"],
      ["Going well", "Bonding"],
      ["Practise next", "Rates of reaction"],
      ["Next mock", "30 January"],
    ],
  },
  {
    who: "Their parent",
    rows: [
      ["Homework", "Handed in on time"],
      ["Going well", "Bonding"],
      ["Working on", "Rates of reaction"],
      ["Not started yet", "Energetics"],
    ],
  },
];

const FAQ = [
  {
    q: "Which subjects does it work for?",
    a: "Any subject at IGCSE, O Level or A Level. Upload your syllabus and avora drafts the topic list for you to check.",
  },
  {
    q: "Does the AI make decisions for me?",
    a: "No. avora suggests and you decide. You can change anything it suggests, and predicted grades come from the grade boundaries you set.",
  },
  {
    q: "How do students and parents join?",
    a: "Students join with a class code. Parents use a private link that shows only their own child.",
  },
  {
    q: "Who can see my students' work?",
    a: "You, the student and that student's parent. Our privacy policy explains what we store, where, and why.",
  },
  {
    q: "What does it cost?",
    a: "The beta is $20. After that it's 200\u00a0QAR a month plus 50\u00a0QAR for each student. The first 10 tutors pay less: 150\u00a0QAR a month plus 30\u00a0QAR for each student. For a tutor with 15 students that is 950\u00a0QAR a month, or 600\u00a0QAR for one of the first 10.",
  },
];

/** The contact question exists only once there is a monitored inbox behind it. */
export function faqItems(contactEmail: string | null) {
  if (!contactEmail) return FAQ;
  return [
    ...FAQ,
    {
      q: "Can I talk to a person?",
      a: `Yes. Email ${contactEmail} and you'll get a reply from the person building avora, not a bot.`,
    },
  ];
}
