// Prefer Herdr's listed status, falling back to the terminal's reported state.
// Message text and background-command labels are not evidence that work is idle.
export const reportedStatus = (terminal, listed) => listed?.get(terminal?.address) ?? terminal?.status;
