/**
 * Official Strava API Brand Guidelines compliant UI components
 * Reference: https://developers.strava.com/guidelines/ (Sept 29, 2025)
 * Uses official unmodified SVG assets downloaded directly from developers.strava.com:
 * - /brand/strava/btn_strava_connect_with_orange.svg (exact 48px @1x height)
 * - /brand/strava/api_logo_pwrdBy_strava_horiz_orange.svg
 * - "View on Strava" link in #FC5200 bold + underlined
 */

export function ConnectWithStravaButton({
  onClick,
  disabled = false,
  fullWidth = false,
}: {
  onClick: () => void;
  disabled?: boolean;
  fullWidth?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label="Connect with Strava"
      className={`${
        fullWidth ? 'w-full flex justify-center' : 'inline-flex'
      } items-center rounded-md bg-transparent p-0 border-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#FC5200] focus-visible:ring-offset-2 transition-opacity hover:opacity-92 active:opacity-85 disabled:opacity-50 shrink-0 cursor-pointer`}
    >
      <img
        src="/brand/strava/btn_strava_connect_with_orange.svg"
        alt="Connect with Strava"
        className="h-12 w-auto block select-none"
        draggable={false}
      />
    </button>
  );
}

export function PoweredByStravaBadge({ compact = false }: { compact?: boolean }) {
  return (
    <img
      src="/brand/strava/api_logo_pwrdBy_strava_horiz_orange.svg"
      alt="Powered by Strava"
      className={`${compact ? 'h-4' : 'h-5'} w-auto inline-block select-none`}
      draggable={false}
    />
  );
}

export function ViewOnStravaLink({
  activityId,
  stopPropagation = false,
  className = '',
}: {
  activityId: string;
  stopPropagation?: boolean;
  className?: string;
}) {
  return (
    <a
      href={`https://www.strava.com/activities/${activityId}`}
      target="_blank"
      rel="noreferrer"
      onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
      className={`text-[11px] font-semibold text-[#FC5200] underline underline-offset-2 hover:text-[#E34A00] shrink-0 ${className}`}
    >
      View on Strava
    </a>
  );
}
