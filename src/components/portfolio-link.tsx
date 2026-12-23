"use client";

import type { ReactNode } from "react";
import { useAppearanceColor } from "@/lib/appearance-store";
import { portfolioUrl } from "@/lib/links";

export function PortfolioLink({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	const color = useAppearanceColor();
	return (
		<a
			href={portfolioUrl(color)}
			target="_blank"
			rel="noopener noreferrer"
			className={className}
		>
			{children}
		</a>
	);
}
