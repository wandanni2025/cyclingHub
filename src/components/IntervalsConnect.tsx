import { useEffect } from 'react';
import { useIntervalsOAuth } from '../hooks/useIntervalsOAuth';
import { useI18n } from '../i18n';

interface IntervalsConnectProps {
  /** OAuth state from parent (shared instance) */
  oauth: ReturnType<typeof useIntervalsOAuth>;
  /** Callback when athlete profile is fetched with FTP info */
  onFtpFetched?: (ftp: number) => void;
}

/**
 * Intervals.icu connection component.
 * Pure OAuth2 flow: click "连接" → redirect to ICU → callback with token → auto-fetch athlete profile.
 * Shows athlete name + FTP info when connected.
 */
export function IntervalsConnect({ oauth, onFtpFetched }: IntervalsConnectProps) {
  const { pick } = useI18n();
  const athleteFtp = oauth.athlete?.ftp;

  useEffect(() => {
    if (athleteFtp && onFtpFetched) {
      onFtpFetched(athleteFtp);
    }
  }, [athleteFtp, onFtpFetched]);

  // OAuth connected — show connected state (with or without athlete info)
  if (oauth.connected) {
    return (
      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-green-900/40 border border-green-700/50 rounded-lg">
          <span className="text-green-400">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
              <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z" clipRule="evenodd" />
            </svg>
          </span>
          {oauth.athlete ? (
            <>
              <span className="text-xs text-green-300 font-medium">{oauth.athlete.name}</span>
              {oauth.athlete.ftp && (
                <span className="text-xs text-green-400/70 ml-1">FTP {oauth.athlete.ftp}W</span>
              )}
            </>
          ) : (
            <span className="text-xs text-green-300 font-medium">{pick('已连接', 'Connected')}</span>
          )}
        </div>
        <button
          onClick={oauth.disconnect}
          className="text-xs text-gray-500 hover:text-red-400 transition-colors"
          title={pick('断开连接', 'Disconnect')}
        >
          {pick('断开连接', 'Disconnect')}
        </button>
      </div>
    );
  }

  // Not connected — show OAuth connect button / authorize link
  return (
    <div className="flex items-center gap-2 shrink-0 flex-wrap">
      {!oauth.authorizeUrl ? (
        <button
          onClick={oauth.connect}
          disabled={oauth.connecting}
          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-600 text-white text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5"
        >
          {oauth.connecting ? (
            <span className="inline-block w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
          ) : (
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
              <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z" />
            </svg>
          )}
          {pick('连接 Intervals.icu', 'Connect Intervals.icu')}
        </button>
      ) : (
        <a
          href={oauth.authorizeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5"
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
            <path d="M12.232 4.232a2.5 2.5 0 013.536 3.536l-1.225 1.224a.75.75 0 001.061 1.06l1.224-1.224a4 4 0 00-5.656-5.656l-3 3a4 4 0 00.225 5.865.75.75 0 00.977-1.138 2.5 2.5 0 01-.142-3.667l3-3z" />
            <path d="M11.603 7.963a.75.75 0 00-.977 1.138 2.5 2.5 0 01.142 3.667l-3 3a2.5 2.5 0 01-3.536-3.536l1.225-1.224a.75.75 0 00-1.061-1.06l-1.224 1.224a4 4 0 105.656 5.656l3-3a4 4 0 00-.225-5.865z" />
          </svg>
          {pick('前往 Intervals.icu 授权', 'Authorize on Intervals.icu')}
        </a>
      )}
      {oauth.error && (
        <span className="text-xs text-red-400">{oauth.error}</span>
      )}
    </div>
  );
}
