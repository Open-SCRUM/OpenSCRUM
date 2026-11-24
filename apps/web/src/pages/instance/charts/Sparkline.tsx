/**
 * A small line of how a figure moved. The picture is for looking at: what it
 * says is in `description`, which a screen reader gets instead.
 */
export function Sparkline({ values, description }: { values: number[]; description: string }) {
  const width = 100;
  const height = 24;
  const top = Math.max(...values, 1);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  // Leaves room for the line's own thickness at the top and bottom.
  const y = (value: number) => height - 2 - (value / top) * (height - 4);
  const points = values.map((value, index) => `${(index * step).toFixed(1)},${y(value).toFixed(1)}`).join(' ');

  return (
    <svg
      role="img"
      aria-label={description}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="h-6 w-full overflow-visible"
    >
      <line x1="0" x2={width} y1={height - 1} y2={height - 1} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <polyline
        points={points}
        fill="none"
        className="stroke-primary"
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
