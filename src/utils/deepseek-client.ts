import { api } from "@/utils/api";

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
 * Calls the backend endpoint `/api/openapi/ai/story-to-bullet-points`.
 * Does not generate fallback answers if the API call fails.
 */
export async function extractTopicsFromStory(
	experienceTitle: string,
	organization: string | undefined,
	storyAnswer: string
): Promise<string[]> {
	const res = await api.storyToBulletPoints({
		story: storyAnswer,
		role: experienceTitle,
		company: organization,
	});

	if (!Array.isArray(res?.bullets)) {
		return [];
	}

	return res.bullets
		.map((line) => String(line).replace(/^[•\-\*\d\.\s]+/, "").trim())
		.filter((line) => line.length > 0);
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
 * Follow-up question generator placeholder.
 * No backend API exists yet for follow-up questions, so no answer is generated.
 */
export async function generateFollowUpQuestionForTopic(
	_topic: string,
	_experienceTitle: string,
	_organization?: string,
	_targetRole?: string
): Promise<string> {
	return "";
}
