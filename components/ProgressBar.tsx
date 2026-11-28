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
            className={`w-full bg-gray-200 rounded-full ${heightClass} dark:bg-gray-700`}
        >
            <div 
                className={`${colorClass} ${heightClass} rounded-full transition-all duration-500 ease-out`} 
                style={{ width: `${clamped}%` }}
            ></div>
        </div>
    );
};

export default ProgressBar;