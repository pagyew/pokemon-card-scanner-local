import { Suspense } from "react";
import ScanJournal from "./ScanJournal.jsx";
import "./scan-journal.css";

export const metadata = { title: "Журнал сканирования" };

export default function ScanJournalPage() {
  return (
    <Suspense fallback={<p role="status">Открываем журнал…</p>}>
      <ScanJournal />
    </Suspense>
  );
}
