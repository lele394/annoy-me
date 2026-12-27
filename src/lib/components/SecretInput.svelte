<script lang="ts">
	// Masked text field for the Spicy master password that password managers (Google Password
	// Manager, iCloud Keychain, 1Password, LastPass, Bitwarden, …) leave alone.
	//
	// Password managers only offer to save/autofill real `type="password"` fields. This renders a
	// plain text input masked with CSS (`-webkit-text-security: disc`, supported in Chromium and
	// Safari) plus `autocomplete="off"` and the common ignore attributes, so the master password
	// never triggers a "Save password?" prompt or autofill UI. In browsers without CSS masking
	// (Firefox) it falls back to `type="password"` so the text stays hidden.

	const maskSupported =
		typeof CSS !== 'undefined' &&
		typeof CSS.supports === 'function' &&
		(CSS.supports('-webkit-text-security', 'disc') || CSS.supports('text-security', 'disc'));

	interface Props {
		id: string;
		value: string;
		oninput: (value: string) => void;
		disabled?: boolean;
		placeholder?: string;
	}

	let { id, value, oninput, disabled = false, placeholder = '' }: Props = $props();
</script>

<input
	{id}
	class="input {maskSupported ? 'secret-input' : ''}"
	type={maskSupported ? 'text' : 'password'}
	{value}
	oninput={(event) => oninput(event.currentTarget.value)}
	{disabled}
	{placeholder}
	autocomplete="off"
	autocapitalize="off"
	autocorrect="off"
	spellcheck="false"
	data-1p-ignore="true"
	data-lpignore="true"
	data-bwignore="true"
	data-form-type="other"
/>
