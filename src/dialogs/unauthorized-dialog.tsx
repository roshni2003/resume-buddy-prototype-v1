import { useEffect, useState } from "react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { UNAUTHORIZED_EVENT, UNAUTHORIZED_FLAG_KEY } from "@/utils/api";
import { clearAuthToken } from "@/utils/auth-token";
import { redirectToZuvyLogin } from "@/utils/zuvy-redirect";

export function UnauthorizedDialog() {
	const [isOpen, setIsOpen] = useState(false);

	useEffect(() => {
		const openUnauthorizedDialog = () => {
			// This handler is only invoked from the backend 401 signal (event/flag),
			// meaning a token *was sent* and *was rejected*.
			setIsOpen(true);
		};

		// 1) If an unauthorized happened before this component mounted, show it immediately,
		//    and clear the sticky flag so it doesn't keep re-opening across reloads.
		try {
			if (window.sessionStorage.getItem(UNAUTHORIZED_FLAG_KEY) === "1") {
				window.sessionStorage.removeItem(UNAUTHORIZED_FLAG_KEY);
				openUnauthorizedDialog();
			}
		} catch {
			// ignore
		}

		const handleAuthChanged = () => {
			try {
				window.sessionStorage.removeItem(UNAUTHORIZED_FLAG_KEY);
			} catch {
				// ignore
			}
			setIsOpen(false);
		};

		window.addEventListener(UNAUTHORIZED_EVENT, openUnauthorizedDialog);
		window.addEventListener("auth_changed", handleAuthChanged);
		return () => {
			window.removeEventListener(UNAUTHORIZED_EVENT, openUnauthorizedDialog);
			window.removeEventListener("auth_changed", handleAuthChanged);
		};
	}, []);

	const handleAction = () => {
		setIsOpen(false);
		try {
			window.sessionStorage.removeItem(UNAUTHORIZED_FLAG_KEY);
		} catch {
			// ignore
		}
		// Clear stored token so we don't keep sending a rejected token.
		clearAuthToken();
		const isLocalhost =
			typeof window !== "undefined" &&
			(window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
		if (isLocalhost) {
			window.location.reload();
			return;
		}
		redirectToZuvyLogin();
	};

	const handleOpenChange = (open: boolean) => {
		setIsOpen(open);
		if (!open) {
			try {
				window.sessionStorage.removeItem(UNAUTHORIZED_FLAG_KEY);
			} catch {
				// ignore
			}
		}
	};

	return (
		<AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Session Expired</AlertDialogTitle>
					<AlertDialogDescription>
						Your session has expired. To continue creating and saving your resume, please sign in again.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogAction onClick={handleAction}>Sign in with Zuvy</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
