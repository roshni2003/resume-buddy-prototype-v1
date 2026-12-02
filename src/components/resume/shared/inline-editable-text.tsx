import { debounce } from "es-toolkit";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/utils/style";

type InlineEditableTextProps = Omit<React.ComponentProps<"span">, "onChange"> & {
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	placeholderClassName?: string;
	singleLine?: boolean;
	digitsOnly?: boolean;
	maxDigits?: number;
	sanitize?: (value: string) => string;
	as?: "span" | "a";
	href?: string;
};

export function InlineEditableText({
	value,
	onChange,
	placeholder,
	placeholderClassName,
	singleLine = false,
	digitsOnly = false,
	maxDigits,
	sanitize,
	className,
	as = "span",
	href,
	...props
}: InlineEditableTextProps) {
	const ref = useRef<HTMLElement>(null);
	const [isFocused, setIsFocused] = useState(false);
	const isEmpty = value.trim().length === 0;
	const Comp = as;

	const applyConstraints = (raw: string) => {
		let next = raw;
		if (digitsOnly) {
			next = next.replace(/\D/g, "");
		}
		if (maxDigits !== undefined) {
			if (digitsOnly) {
				next = next.slice(0, maxDigits);
			} else {
				let digits = 0;
				next = Array.from(next)
					.filter((ch) => {
						if (/\d/.test(ch)) {
							if (digits >= maxDigits) return false;
							digits += 1;
						}
						return true;
					})
					.join("");
			}
		}
		return sanitize ? sanitize(next) : next;
	};

	useEffect(() => {
		if (!ref.current) return;
		if (isFocused) return;
		ref.current.textContent = value;
	}, [value, isFocused, as]);

	const debouncedOnChange = useMemo(() => debounce(onChange, 100), [onChange]);

	return (
		<Comp
			// biome-ignore lint/suspicious/noExplicitAny: ref needs to be any for dynamic component support between span and a
			ref={ref as any}
			href={as === "a" ? href : undefined}
			contentEditable
			suppressContentEditableWarning
			inputMode={digitsOnly ? "numeric" : props.inputMode}
			data-placeholder={placeholder}
			onFocus={() => setIsFocused(true)}
			onBlur={(event) => {
				debouncedOnChange.cancel();
				setIsFocused(false);
				const rawVal = (event.currentTarget as HTMLElement).textContent ?? "";
				const finalVal = applyConstraints(rawVal);
				if (finalVal !== rawVal) {
					(event.currentTarget as HTMLElement).textContent = finalVal;
				}
				if (finalVal !== value) {
					onChange(finalVal);
				}
			}}
			onKeyDown={(event) => {
				if (singleLine && event.key === "Enter") {
					event.preventDefault();
					(event.currentTarget as HTMLElement).blur();
					return;
				}
				if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
					if (digitsOnly && !/^\d$/.test(event.key)) {
						event.preventDefault();
						return;
					}
					if (maxDigits !== undefined && (digitsOnly || /^\d$/.test(event.key))) {
						const el = event.currentTarget as HTMLElement;
						const sel = window.getSelection();
						const selectedText =
							sel && sel.rangeCount > 0 && el.contains(sel.anchorNode) ? sel.toString() : "";
						const currentDigits = (el.textContent ?? "").replace(/\D/g, "").length;
						const selectedDigits = selectedText.replace(/\D/g, "").length;
						if (currentDigits - selectedDigits >= maxDigits) {
							event.preventDefault();
							return;
						}
					}
				}
			}}
			onClick={(event) => {
				if (as === "a" && href) {
					if (event.ctrlKey || event.metaKey) {
						window.open(href, "_blank", "noopener,noreferrer");
					} else {
						// Prevent default navigation to allow editing on simple click.
						// Browsers normally handle contentEditable caret placement
						// but preventing default on the 'a' tag ensures no unwanted
						// side effects like mail/dialer app triggers.
						event.preventDefault();
					}
				}
			}}
			onInput={(event) => {
				const el = event.currentTarget as HTMLElement;
				const rawVal = el.textContent ?? "";
				const nextVal = applyConstraints(rawVal);
				if (nextVal !== rawVal) {
					const sel = window.getSelection();
					let caretOffset = nextVal.length;
					if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode)) {
						const range = sel.getRangeAt(0);
						const preRange = range.cloneRange();
						preRange.selectNodeContents(el);
						preRange.setEnd(range.endContainer, range.endOffset);
						caretOffset = applyConstraints(preRange.toString()).length;
					}
					el.textContent = nextVal;
					if (sel) {
						const newRange = document.createRange();
						const textNode = el.firstChild;
						if (textNode) {
							newRange.setStart(textNode, Math.min(caretOffset, textNode.textContent?.length ?? 0));
						} else {
							newRange.setStart(el, 0);
						}
						newRange.collapse(true);
						sel.removeAllRanges();
						sel.addRange(newRange);
					}
				}
				debouncedOnChange(nextVal);
			}}
			className={cn(
				"break-anywhere inline-block min-w-[4ch] max-w-full cursor-text rounded-sm outline-none hover:ring-1 hover:ring-blue-300 focus:ring-2 focus:ring-blue-500",
				isEmpty &&
					cn(
						"before:pointer-events-none before:content-[attr(data-placeholder)] print:before:content-none print:hidden",
						placeholderClassName || "before:text-muted-foreground",
					),
				className,
			)}
			{...props}
		/>
	);
}
