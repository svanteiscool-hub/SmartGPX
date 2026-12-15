interface GpsIndicatorProps {
  accuracy: number | null;
  error: string | null;
  isWatching: boolean;
  className?: string;
}

export function GpsIndicator({
  accuracy,
  error,
  isWatching,
  className,
}: GpsIndicatorProps) {
  const rootClass = ['gps-indicator', className].filter(Boolean).join(' ');
  if (error) {
    return (
      <div className={`${rootClass} gps-error`}>
        <span className="gps-dot" />
        GPS: {error}
      </div>
    );
  }

  if (!isWatching || accuracy === null) {
    return (
      <div className={`${rootClass} gps-waiting`}>
        <span className="gps-dot" />
        Acquiring GPS…
      </div>
    );
  }

  const quality =
    accuracy <= 10 ? 'excellent' : accuracy <= 25 ? 'good' : 'fair';

  return (
    <div className={`${rootClass} gps-${quality}`}>
      <span className="gps-dot" />
      GPS ±{Math.round(accuracy)}m
    </div>
  );
}
