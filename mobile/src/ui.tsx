// Small shared pieces of the phone page: icons, avatars, status.
import type { RemoteTaskStatus } from '../../app/src/shared/remote-protocol';
import { AGENT_MARK_VIEWBOX, AgentMark, CLAUDE_MARK, OPENAI_MARK } from '../../app/src/renderer/components/agent-marks';
import { t } from './i18n';

const PATHS: Record<string, string> = {
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h10',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  terminal: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
  pencil: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14M20 20l-4-4',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  tool: 'M14 7a4 4 0 0 1-5 5l-5 5 2 2 5-5a4 4 0 0 1 5-5l-2 2 0 2 2 0 2-2',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  sun: 'M12 4V2M12 22v-2M4.9 4.9 3.5 3.5M20.5 20.5l-1.4-1.4M4 12H2M22 12h-2M4.9 19.1l-1.4 1.4M20.5 3.5l-1.4 1.4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5',
  auto: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
  back: 'M15 18l-6-6 6-6',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  send: 'M5 12h14M13 6l6 6-6 6',
  stop: 'M7 7h10v10H7z',
  bell: 'M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0',
  scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10',
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
  share: 'M12 3v12M8 7l4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  check: 'M5 12l5 5 9-10',
  x: 'M6 6l12 12M18 6L6 18',
  computer: 'M4 5h16v11H4zM8 20h8M12 16v4',
  question: 'M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
  team: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M16 11a3 3 0 1 0 0-6M3 20c0-3 2.5-5 5-5s5 2 5 5M14 15c2.5 0 7 1 7 5',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6',
};

export function Icon({ name, size = 18, stroke = 2 }: { name: keyof typeof PATHS | string; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

/** As on the computer: a letter on a colour taken from the name. */
export function Avatar({ alias, size = 40 }: { alias: string; size?: number }) {
  const hue = ([...alias].reduce((n, c) => n + c.charCodeAt(0), 0) * 67) % 360;
  const letter = /[㐀-鿿]/.test(alias) ? alias.replace(/^[小老阿]/, '').charAt(0) : alias.length <= 2 ? alias : alias.charAt(0).toUpperCase();
  return (
    <span className="avatar" style={{ ['--hue' as string]: hue, width: size, height: size, fontSize: size * 0.42 }} aria-hidden>
      {letter}
    </span>
  );
}

export function StatusPill({ status }: { status: RemoteTaskStatus }) {
  return <span className={`pill pill-${status}`}>{t(status)}</span>;
}

export function Dot({ status }: { status: RemoteTaskStatus }) {
  return <span className={`dot dot-${status}`} aria-label={t(status)} />;
}

/** A CLI as its own mark (as on the computer): Claude Code's in its orange, Codex's OpenAI mark, the others theirs. */
export function CliIcon({ id, size = 20 }: { id: string; size?: number }) {
  return (
    <svg className={`cli-icon cli-icon-${id}`} width={size} height={size} viewBox={AGENT_MARK_VIEWBOX[id] ?? '0 0 24 24'} aria-hidden>
      {id === 'claude' ? (
        <path d={CLAUDE_MARK} fill="currentColor" />
      ) : id === 'codex' ? (
        <path d={OPENAI_MARK} fill="currentColor" />
      ) : AGENT_MARK_VIEWBOX[id] ? (
        <AgentMark provider={id} />
      ) : (
        <g>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="none" stroke="currentColor" strokeWidth="2" />
          <text x="12" y="16.5" textAnchor="middle" fontSize="12" fontWeight="700" fill="currentColor" fontFamily="system-ui, sans-serif">
            {id.charAt(0).toUpperCase()}
          </text>
        </g>
      )}
    </svg>
  );
}
