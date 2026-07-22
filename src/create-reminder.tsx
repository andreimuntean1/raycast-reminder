import { Action, ActionPanel, Form, Icon, showToast, Toast, popToRoot } from "@raycast/api";
import { useEffect, useState } from "react";
import { parse } from "./lib/parser";
import { createReminder } from "./lib/schedule";
import { resolveTerminalNotifier } from "./lib/notifier";

function describe(input: string): string {
  const r = parse(input);
  if (!r) return "Add a time, e.g. \"Call mom in 20 minutes\"";
  if (r.recurrence) {
    const rec = r.recurrence;
    const clock = "hour" in rec ? ` at ${String(rec.hour).padStart(2, "0")}:${String(rec.minute).padStart(2, "0")}` : "";
    const label =
      rec.kind === "daily" ? "Every day" :
      rec.kind === "weekly" ? `Every ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][rec.weekday]}` :
      rec.kind === "weekdays" ? "Every weekday" :
      rec.kind === "monthly" ? `Monthly on the ${rec.day}` :
      "Every hour";
    return `${label}${clock} — ${r.text}`;
  }
  return `Fires ${r.fireAt.toLocaleString()} — ${r.text}`;
}

export default function CreateReminder() {
  const [input, setInput] = useState("");

  useEffect(() => {
    // Fail fast with an actionable message if terminal-notifier isn't installed,
    // rather than finding out silently when a reminder doesn't fire later.
    try { resolveTerminalNotifier(); } catch (e) {
      showToast({ style: Toast.Style.Failure, title: "Setup needed", message: String((e as Error).message) });
    }
  }, []);

  async function submit(values: { text: string }) {
    const parsed = parse(values.text);
    if (!parsed) {
      await showToast({ style: Toast.Style.Failure, title: "No time found", message: "Try 'in 20 minutes' or 'tomorrow at 9am'." });
      return;
    }
    try {
      await createReminder(parsed);
      await showToast({ style: Toast.Style.Success, title: "Reminder set", message: describe(values.text) });
      await popToRoot();
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Could not set reminder", message: String((e as Error).message) });
    }
  }

  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Set Reminder" icon={Icon.Bell} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="text"
        title="Reminder"
        placeholder="Call mom in 20 minutes"
        value={input}
        onChange={setInput}
      />
      <Form.Description title="Preview" text={describe(input)} />
    </Form>
  );
}
