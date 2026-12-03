const copy = document.getElementById("copyCli");
let resetCopy;

copy.addEventListener("click", async () => {
    clearTimeout(resetCopy);
    copy.disabled = true;
    try {
        await navigator.clipboard.writeText("curl -fsSL https://carbonhq.sh/install.sh | sh");
        copy.textContent = "Copied ✓";
    } catch {
        copy.textContent = "Copy failed. Try again";
    } finally {
        copy.disabled = false;
        resetCopy = setTimeout(() => { copy.textContent = "Copy install command"; }, 2500);
    }
});

const form = document.getElementById("mailForm");
const email = document.getElementById("mailIn");
const submit = form.querySelector("button[type=submit]");
const hint = document.getElementById("mailHint");
const unavailable = "We couldn’t subscribe you. Please try again.";

form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;

    const body = JSON.stringify(Object.fromEntries(new FormData(form)));
    submit.disabled = true;
    email.readOnly = true;
    form.setAttribute("aria-busy", "true");
    hint.textContent = "Subscribing…";

    try {
        const response = await fetch(form.action, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            signal: AbortSignal.timeout(15_000),
        });
        const result = await response.json();
        if (!response.ok || result?.subscribed !== true) {
            hint.textContent = typeof result?.error === "string" ? result.error : unavailable;
            return;
        }
        hint.textContent = "Thanks, you’re on the list.";
        form.classList.add("sent");
    } catch {
        hint.textContent = unavailable;
    } finally {
        form.removeAttribute("aria-busy");
        if (!form.classList.contains("sent")) {
            email.readOnly = false;
            submit.disabled = false;
        }
    }
});
