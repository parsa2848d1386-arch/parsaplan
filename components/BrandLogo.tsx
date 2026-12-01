import React, { useId } from 'react';

interface BrandLogoProps {
    /** Pixel size of the square SVG mark (default: 24) */
    size?: number;
    /** Additional classes on the SVG element */
    className?: string;
    /** Accessible title (omit or pass empty string if decorative) */
    title?: string;
    /** Force pure deep-navy tile color when placed on a guaranteed light surface */
    onLight?: boolean;
}

const tilePath = (x: number, y: number, w = 104, h = 104, r = 28, rb = 6): string => {
    return [
        `M ${x + r} ${y}`,
        `L ${x + w - r} ${y}`,
        `A ${r} ${r} 0 0 1 ${x + w} ${y + r}`,
        `L ${x + w} ${y + h - r}`,
        `A ${r} ${r} 0 0 1 ${x + w - r} ${y + h}`,
        `L ${x + rb} ${y + h}`,
        `A ${rb} ${rb} 0 0 1 ${x} ${y + h - rb}`,
        `L ${x} ${y + r}`,
        `A ${r} ${r} 0 0 1 ${x + r} ${y}`,
        'Z',
    ].join(' ');
};

const TILE_BOTTOM_LEFT = tilePath(20, 132);
const TILE_MIDDLE = tilePath(76, 76);
const TILE_TOP_RIGHT = tilePath(132, 20);

/**
 * IterPlan ("Iter") stepped three-tile brand mark.
 * Ascending rounded-square progression in deep navy, teal, and warm amber with clean transparent gaps.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
    size = 24,
    className = '',
    title,
    onLight = false,
}) => {
    const rawId = useId();
    const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
    const maskMidId = `iter-mid-${safeId}`;
    const maskTopId = `iter-top-${safeId}`;

    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 256 256"
            width={size}
            height={size}
            className={className}
            aria-hidden={title ? undefined : true}
            role={title ? 'img' : undefined}
        >
            {title ? <title>{title}</title> : null}
            <defs>
                <mask id={maskMidId}>
                    <rect x="0" y="0" width="256" height="256" fill="#ffffff" />
                    <path
                        d={TILE_BOTTOM_LEFT}
                        fill="#000000"
                        stroke="#000000"
                        strokeWidth="20"
                        strokeLinejoin="round"
                    />
                </mask>
                <mask id={maskTopId}>
                    <rect x="0" y="0" width="256" height="256" fill="#ffffff" />
                    <path
                        d={TILE_MIDDLE}
                        fill="#000000"
                        stroke="#000000"
                        strokeWidth="20"
                        strokeLinejoin="round"
                    />
                </mask>
            </defs>

            {/* Top-right warm amber tile */}
            <path d={TILE_TOP_RIGHT} fill="#D87200" mask={`url(#${maskTopId})`} />

            {/* Middle teal tile */}
            <path d={TILE_MIDDLE} fill="#14A69E" mask={`url(#${maskMidId})`} />

            {/* Bottom-left deep navy tile */}
            <path
                d={TILE_BOTTOM_LEFT}
                className={onLight ? 'fill-[#151B4C]' : 'fill-[#151B4C] dark:fill-[#6E84FF]'}
            />
        </svg>
    );
};

export default BrandLogo;
