import React from 'react';

interface Props {
    percentage: number;
    colorClass?: string;
    heightClass?: string;
    label?: string;
}

const ProgressBar: React.FC<Props> = ({
    percentage,
    colorClass = "bg-emerald-500",
    heightClass = "h-2.5",
    label = "درصد پیشرفت",
}) => {
    const clamped = Math.max(0, Math.min(100, Math.round(Number.isFinite(percentage) ? percentage : 0)));
    return (
        <div
            role="progressbar"
            aria-label={label}
            aria-valuenow={clamped}
            aria-valuemin={0}
            aria-valuemax={100}
            className={`w-full bg-[var(--bg-surface-3)] rounded-full overflow-hidden ${heightClass}`}
        >
            <div
                className={`${colorClass} ${heightClass} w-full rounded-full origin-right ltr:origin-left transition-transform duration-500 ease-out`}
                style={{ transform: `scaleX(${clamped / 100})` }}
            ></div>
        </div>
    );
};

export default ProgressBar;