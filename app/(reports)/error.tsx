"use client";

import { Button } from "@/components/Button";

export default function ReportError({ reset }: { reset: () => void }) {
  return (
    <section className="report-page report-error-state" role="alert">
      <div>
        <h1 className="report-title">Report unavailable</h1>
        <p>We couldn't load the report data. Try again in a moment.</p>
        <Button variant="primary" onClick={reset}>Try again</Button>
      </div>
    </section>
  );
}
