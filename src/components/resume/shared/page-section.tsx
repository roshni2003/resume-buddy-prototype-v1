import { useContext } from "react";
import type { SectionItem, SectionType } from "@/schema/resume/data";
import { getSectionTitle } from "@/utils/resume/section";
import { cn } from "@/utils/style";
import { ResumePageContext } from "../preview/context";
import { useResumeStore } from "../store/resume";

type PageSectionProps<T extends SectionType> = {
	type: T;
	className?: string;
	children: (item: SectionItem<T>) => React.ReactNode;
	visibleItemIds?: string[];
};

const SECTION_PLACEHOLDERS: Partial<Record<SectionType, { title: string; subtitle: string }>> = {
	profiles: {
		title: "LinkedIn · GitHub · Portfolio",
		subtitle: "Click to add social or portfolio links",
	},
	experience: {
		title: "Job Title / Role · Company Name",
		subtitle: "Click to add work experience and achievement bullets",
	},
	education: {
		title: "Degree / Program · Institution",
		subtitle: "Click to add education details",
	},
	projects: {
		title: "Project Title",
		subtitle: "Click to add projects and key highlights",
	},
	skills: {
		title: "Core Skill · Framework · Tool",
		subtitle: "Click to add technical and domain skills",
	},
	volunteer: {
		title: "Role · Organization",
		subtitle: "Click to add volunteering and leadership activities",
	},
};

export function PageSection<T extends SectionType>({ type, className, children, visibleItemIds }: PageSectionProps<T>) {
	const section = useResumeStore((state) => state.resume.data.sections[type]);

	const items = section.items.filter((item) => {
		if (item.hidden) return false;
		if (visibleItemIds && !visibleItemIds.includes(item.id)) return false;
		return true;
	});

	const { pageIndex, itemDistribution, showPlaceholders } = useContext(ResumePageContext);
	const isContinuation = (() => {
		if (!itemDistribution || !itemDistribution[type]) return false;
		const firstPageIndex = itemDistribution[type].findIndex((items) => items && items.length > 0);
		return firstPageIndex !== -1 && firstPageIndex < pageIndex;
	})();

	const placeholder = SECTION_PLACEHOLDERS[type];
	if (items.length === 0) {
		if (!showPlaceholders || pageIndex !== 0 || !placeholder || (section.hidden && section.items.length > 0)) {
			return null;
		}
		return (
			<section data-section-id={type} className={cn(`page-section page-section-${type}`, "print:hidden", className)}>
				<h6 className="mb-1.5 text-(--page-primary-color)">{section.title || getSectionTitle(type)}</h6>
				<div className="section-content">
					<div className="rounded border border-dashed border-current/25 px-3 py-2 opacity-55">
						<div className="font-semibold text-[0.95em]">{placeholder.title}</div>
						<div className="text-[0.85em] italic">{placeholder.subtitle}</div>
					</div>
				</div>
			</section>
		);
	}

	if (section.hidden) return null;

	return (
		<section data-section-id={type} className={cn(`page-section page-section-${type}`, className)}>
			{!isContinuation && (
				<h6 className="mb-1.5 text-(--page-primary-color)">{section.title || getSectionTitle(type)}</h6>
			)}

			<div
				className="section-content grid gap-x-(--page-gap-x) gap-y-(--page-gap-y)"
				style={{ gridTemplateColumns: `repeat(${section.columns}, 1fr)` }}
			>
				{items.map((item) => (
					<div
						key={item.id}
						data-item-id={item.id}
						className={cn(`section-item section-item-${type} print:break-inside-avoid`)}
					>
						{children(item)}
					</div>
				))}
			</div>
		</section>
	);
}
