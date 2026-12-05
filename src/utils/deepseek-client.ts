import {
	api,
	type ConductEducationStoryInterviewRequest,
	type ConductExperienceStoryInterviewRequest,
	type ConductProjectStoryInterviewRequest,
	type ConductStoryInterviewResponse,
	type ConductVolunteeringStoryInterviewRequest,
	type StorySectionType,
	type SyncStoryInterviewRequest,
	type SyncStoryInterviewResponse,
} from "@/utils/api";

/**
 * Backend-Only AI Helpers
 * All AI responses come strictly from backend APIs.
 * Where an API call is not available or fails, no answer is generated.
 */

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseBulletLines(raw: string): string[] {
	return raw
		.replace(/<\/(li|p|div|br)>/gi, "\n")
		.replace(/<[^>]*>/g, "")
		.split("\n")
		.map((line) => line.replace(/^[•\-\*\d\.\s]+/, "").trim())
		.filter((line) => line.length > 5);
}

/**
 * Generate focused experience resume bullets via backend AI endpoint when a valid resume UUID exists.
 * Does not generate fallback answers when the API call is not done or fails.
 */
export async function generateBulletsWithDeepSeek(
	experienceTitle: string,
	organization: string | undefined,
	userAnswer: string,
	existingContext: string = "",
	options: { resumeId?: string | null; category?: string } = {}
): Promise<string[]> {
	const resumeId = options.resumeId;
	if (!resumeId || !UUID_REGEX.test(resumeId)) {
		return [];
	}

	const contextValue = [
		`Role/Topic: ${experienceTitle}${organization ? ` at ${organization}` : ""}`,
		existingContext ? `Context: ${existingContext}` : "",
		`Details: ${userAnswer}`,
	]
		.filter(Boolean)
		.join("\n");

	const response = await api.generateAIContent({
		resume_id: resumeId,
		type: options.category === "projects" ? "ProjectsDescription" : "ExperienceDescription",
		value: contextValue,
	});

	const rawOutput = Object.values(response || {}).find((v) => typeof v === "string" && v.trim()) || "";
	return parseBulletLines(rawOutput).slice(0, 2);
}

/**
 * Extract distinct items/topics mentioned in user's story to display in "Here's what I heard" checklist.
 * Calls the backend endpoint `/api/openapi/ai/story-to-bullet-points` and returns `story_id` + `topics`.
 * Does not generate fallback answers if the API call fails.
 */
export async function extractTopicsFromStory(
	experienceTitle: string,
	organization: string | undefined,
	storyAnswer: string,
	sectionType?: StorySectionType
): Promise<{ storyId: string; topics: string[] }> {
	const res = await api.storyToBulletPoints({
		story: storyAnswer,
		role: experienceTitle,
		company: organization,
		section_type: sectionType,
	});

	if (!Array.isArray(res?.bullets)) {
		return { storyId: res?.story_id || "", topics: [] };
	}

	return {
		storyId: res.story_id || "",
		topics: res.bullets
			.map((line) => String(line).replace(/^[•\-\*\d\.\s]+/, "").trim())
			.filter((line) => line.length > 0),
	};
}

export type ExperienceLevel = "junior" | "mid" | "senior" | "lead";

/**
 * Detect experience level based on title, target role, and description
 */
export function detectExperienceLevel(
	experienceTitle: string,
	targetRole?: string,
	_description?: string
): ExperienceLevel {
	const tLower = (experienceTitle || "").toLowerCase();
	const rLower = (targetRole || "").toLowerCase();

	const hasJuniorKeyword =
		/\b(junior|jr\.?|intern|internship|trainee|apprentice|entry[- ]level|fresher|graduate|student|beginner)\b/i.test(tLower) ||
		(/\b(junior|jr\.?|intern|internship|trainee|fresher|entry[- ]level)\b/i.test(rLower) &&
			!/\b(senior|lead|principal|staff|architect|manager)\b/i.test(tLower));

	if (hasJuniorKeyword) {
		return "junior";
	}

	if (
		/\b(lead|principal|staff|architect|director|head of|manager|engineering manager|tech lead|vp)\b/i.test(tLower) ||
		/\b(lead|principal|staff|architect|director|head of|manager|engineering manager|tech lead|vp)\b/i.test(rLower)
	) {
		return "lead";
	}

	if (/\b(senior|sr\.?|veteran|specialist)\b/i.test(tLower) || /\b(senior|sr\.?)\b/i.test(rLower)) {
		return "senior";
	}

	return "mid";
}

/**
 * Conduct one conversational turn for an Experience story bullet via backend
 * `POST /api/openapi/ai/experience-story-interview`.
 */
export async function conductExperienceInterviewTurn(
	payload: ConductExperienceStoryInterviewRequest
): Promise<ConductStoryInterviewResponse> {
	return api.conductStoryInterview(payload);
}

/**
 * Conduct one conversational turn for a Project story bullet via backend
 * `POST /api/openapi/ai/project-story-interview`.
 */
export async function conductProjectInterviewTurn(
	payload: ConductProjectStoryInterviewRequest
): Promise<ConductStoryInterviewResponse> {
	return api.conductProjectStoryInterview(payload);
}

/**
 * Conduct one conversational turn for an Education story bullet via backend
 * `POST /api/openapi/ai/education-story-interview`.
 */
export async function conductEducationInterviewTurn(
	payload: ConductEducationStoryInterviewRequest
): Promise<ConductStoryInterviewResponse> {
	return api.conductEducationStoryInterview(payload);
}

/**
 * Conduct one conversational turn for a Volunteering story bullet via backend
 * `POST /api/openapi/ai/volunteering-story-interview`.
 */
export async function conductVolunteeringInterviewTurn(
	payload: ConductVolunteeringStoryInterviewRequest
): Promise<ConductStoryInterviewResponse> {
	return api.conductVolunteeringStoryInterview(payload);
}

/**
 * Uniformly dispatch one story interview turn to the endpoint matching `sectionType`.
 */
export async function conductStoryInterviewBySection(
	sectionType: StorySectionType,
	params: {
		story_id: string;
		topic?: string;
		title?: string;
		subtitle?: string;
		technologies?: string;
		conversation_history?: Array<{ role: "user" | "assistant"; content: string }>;
		latest_answer: string;
	}
): Promise<ConductStoryInterviewResponse> {
	const base = {
		story_id: params.story_id,
		topic: params.topic,
		conversation_history: params.conversation_history,
		latest_answer: params.latest_answer,
	};

	const handlers: Record<StorySectionType, () => Promise<ConductStoryInterviewResponse>> = {
		experience: () =>
			api.conductStoryInterview({
				...base,
				role_title: params.title,
				company_name: params.subtitle,
			}),
		project: () =>
			api.conductProjectStoryInterview({
				...base,
				project_name: params.title,
				technologies_used: params.technologies || params.subtitle,
			}),
		education: () =>
			api.conductEducationStoryInterview({
				...base,
				degree_or_course: params.title,
				institution_name: params.subtitle,
			}),
		volunteering: () =>
			api.conductVolunteeringStoryInterview({
				...base,
				organization_or_initiative: params.subtitle || params.title,
			}),
	};

	return handlers[sectionType]();
}

/**
 * Persist completed story interview conversations & token usage via backend
 * `POST /api/openapi/ai/story-interview/sync`.
 */
export async function syncStoryInterviewSession(
	payload: SyncStoryInterviewRequest
): Promise<SyncStoryInterviewResponse> {
	return api.syncStoryInterview(payload);
}
