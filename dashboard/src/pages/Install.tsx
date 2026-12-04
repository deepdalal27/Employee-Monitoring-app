import { useAuth } from '../auth';
import { Page } from '../components/Layout';
import { Card, useToast } from '../components/ui';
import { useApi } from '../hooks';
import { Icon } from '../components/icons';

type Downloads = { files: { name: string; size: number; url: string }[]; external_url: string | null };

function platformOf(name: string) {
  if (/\.(exe|msi)$/i.test(name)) return 'Windows';
  if (/\.(dmg|pkg)$/i.test(name) || /mac/i.test(name)) return 'macOS';
  return 'Linux';
}

export function Install() {
  const { settings, me } = useAuth();
  const toast = useToast();
  const { data } = useApi<Downloads>('/api/downloads');
  const server = window.location.origin;
  const s = settings;

  return (
    <Page title="Install the agent" sub="A small desktop app that records work time. Install it once on each office computer.">
      <div className="grid g-main">
        <Card title="Set up a computer" label="About 2 minutes">
          <ol className="steps">
            <li>
              <div>
                <b>Download the installer</b>
                <div className="filters" style={{ marginTop: 10 }}>
                  {data?.files.map((f) => (
                    <a key={f.name} className="btn secondary sm" href={f.url} download>
                      <Icon name="download" /> {platformOf(f.name)} · {(f.size / 1048576).toFixed(0)} MB
                    </a>
                  ))}
                  {data?.external_url && (
                    <a className="btn secondary sm" href={data.external_url} target="_blank" rel="noreferrer">
                      <Icon name="download" /> Download page
                    </a>
                  )}
                  {data && !data.files.length && !data.external_url && (
                    <span className="muted small">
                      {me?.role === 'admin'
                        ? 'No installer yet. Build it from GitHub (Actions → Release) and either put the files in the server’s data/downloads folder or set the download link in Settings → Company.'
                        : 'Your admin has not published the installer yet.'}
                    </span>
                  )}
                </div>
              </div>
            </li>
            <li>
              <div>
                <b>Install and open WorkPulse</b>
                <p className="muted small" style={{ margin: '4px 0 0' }}>
                  On Windows, if SmartScreen warns about an unknown publisher, choose <i>More info → Run anyway</i>. The agent starts with the computer and sits in the system tray.
                </p>
              </div>
            </li>
            <li>
              <div>
                <b>Enter this server address</b>
                <div className="filters" style={{ marginTop: 8 }}>
                  <code className="input" style={{ fontFamily: 'var(--mono)', userSelect: 'all' }}>{server}</code>
                  <button
                    className="btn ghost sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(server);
                      toast('Copied');
                    }}
                  >
                    Copy
                  </button>
                </div>
              </div>
            </li>
            <li>
              <div>
                <b>Sign in with the employee’s work email and password</b>
                <p className="muted small" style={{ margin: '4px 0 0' }}>
                  The employee reads and accepts the monitoring notice once. Tracking then starts{s?.auto_start_tracking ? ' automatically' : ' when they press Start'}.
                </p>
              </div>
            </li>
            <li>
              <div>
                <b>macOS only: allow permissions</b>
                <p className="muted small" style={{ margin: '4px 0 0' }}>
                  System Settings → Privacy &amp; Security → allow WorkPulse under <i>Screen Recording</i> (for screenshots) and <i>Accessibility</i> (for window titles). When macOS asks whether WorkPulse may control the browser, allow it (for website names). Then quit and reopen WorkPulse.
                </p>
              </div>
            </li>
          </ol>
        </Card>
        <Card title="What gets recorded" label="Shown to every employee">
          <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 8 }}>
            <li>Clock-in and clock-out times, and working vs idle time (idle after {s?.idle_threshold_min ?? 5} min without input)</li>
            <li>Whether the keyboard or mouse was used each second. <b>Never what was typed.</b></li>
            <li>The app in use{s?.track_titles ? ' and its window title' : ''}</li>
            {s?.track_urls && <li>The website name in the browser (e.g. mail.google.com), not the full address</li>}
            {s && s.screenshots_per_hour > 0 ? (
              <li>
                {s.screenshots_per_hour} screenshot{s.screenshots_per_hour === 1 ? '' : 's'} per hour at random moments{s.blur_screenshots ? ', blurred' : ''}, kept {s.screenshot_retention_days} days
              </li>
            ) : (
              <li>No screenshots</li>
            )}
          </ul>
          <p className="muted small">Nothing is recorded while tracking is stopped, the screen is locked, or the computer is asleep. Employees can see all of their own data under My day.</p>
        </Card>
      </div>
    </Page>
  );
}
