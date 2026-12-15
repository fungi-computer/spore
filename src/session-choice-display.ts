const activityDateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "medium",
});

/** Retain the time when conversations share an activity date. */
export function formatConversationActivity(updatedAt: number) {
  return activityDateTime.format(updatedAt);
}

/** One label and activity column for landing, resume and CLI history. */
export function sessionChoiceDisplay(
  session: Readonly<{ title: string; updatedAt: number }>,
) {
  return {
    title: session.title.trim() || "Untitled",
    when: formatConversationActivity(session.updatedAt),
  };
}
