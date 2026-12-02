import { createContext } from "react";

export const ResumePageContext = createContext<{
	pageIndex: number;
	itemDistribution?: Record<string, string[][]>;
	showPlaceholders?: boolean;
}>({ pageIndex: 0, showPlaceholders: false });
