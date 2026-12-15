import { useEffect, useState } from 'react';
import {
  clearLastCrashReport,
  getLastCrashReport,
  type CrashReport,
} from '../lib/crashLog';

/** Shows what happened right before the last crash (Android build diagnostics). */
export function CrashReportBanner() {
  const [report, setReport] = useState<CrashReport | null>(() => getLastCrashReport());

  useEffect(() => {
    const refresh = () => setReport(getLastCrashReport());
    window.addEventListener('smartgpx-crash-report', refresh);
    return () => window.removeEventListener('smartgpx-crash-report', refresh);
  }, []);

  if (!report) return null;

  return (
    <section className="crash-report" role="alert">
      <h2 className="crash-report-title">The app crashed last time</h2>
      <p className="crash-report-reason">
        {new Date(report.at).toLocaleString('sv-SE')} — {report.message.split('\n')[0]}
      </p>
      <pre className="crash-report-log">
        {[...report.crumbs.slice(-12), ...report.message.split('\n').slice(1, 6)].join('\n')}
      </pre>
      <p className="crash-report-hint">Take a screenshot of this box and send it to me.</p>
      <button type="button" className="ui-button ui-button-plain" onClick={clearLastCrashReport}>
        Dismiss
      </button>
    </section>
  );
}
