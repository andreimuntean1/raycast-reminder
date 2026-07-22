import { Action, ActionPanel, Color, Icon, List, showToast, Toast, confirmAlert, launchCommand, LaunchType } from "@raycast/api";
import { useEffect, useState } from "react";
import { readStore } from "./lib/store";
import { deleteReminder } from "./lib/schedule";
import { reconcile } from "./lib/reconcile";
import type { Reminder } from "./lib/types";

function subtitle(r: Reminder): string {
  if (!r.recurrence) return new Date(r.fireAt).toLocaleString();
  const rec = r.recurrence;
  const clock = "hour" in rec ? ` at ${String(rec.hour).padStart(2, "0")}:${String(rec.minute).padStart(2, "0")}` : "";
  switch (rec.kind) {
    case "daily": return `Every day${clock}`;
    case "weekly": return `Every ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][rec.weekday]}${clock}`;
    case "weekdays": return `Every weekday${clock}`;
    case "monthly": return `Monthly on the ${rec.day}${clock}`;
    case "hourly": return "Every hour";
  }
}

export default function Reminders() {
  const [items, setItems] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);

  function refresh() {
    const all = [...readStore().reminders].sort((a, b) => new Date(a.fireAt).getTime() - new Date(b.fireAt).getTime());
    setItems(all);
  }

  useEffect(() => {
    (async () => {
      await reconcile(); // backstop: fire anything missed while the Mac was off
      refresh();
      setLoading(false);
    })();
  }, []);

  async function remove(r: Reminder) {
    if (await confirmAlert({ title: "Delete reminder?", message: r.text, icon: Icon.Trash })) {
      await deleteReminder(r.id);
      await showToast({ style: Toast.Style.Success, title: "Deleted" });
      refresh();
    }
  }

  return (
    <List isLoading={loading} searchBarPlaceholder="Search reminders">
      <List.EmptyView icon={Icon.BellDisabled} title="No reminders" description="Create one with the Create Reminder command." />
      {items.map((r) => (
        <List.Item
          key={r.id}
          icon={{ source: r.recurrence ? Icon.Repeat : Icon.Bell, tintColor: Color.PrimaryText }}
          title={r.text}
          subtitle={subtitle(r)}
          actions={
            <ActionPanel>
              <Action
                title="Edit"
                icon={Icon.Pencil}
                onAction={() => launchCommand({ name: "create-reminder", type: LaunchType.UserInitiated })}
              />
              <Action title="Delete" icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => remove(r)} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
