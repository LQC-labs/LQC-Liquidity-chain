export async function readPublication() {
    try {
        const response = await fetch('./launchpad-sales.json', {cache: 'no-store'});
        if (!response.ok) return;
        const profile = await response.json();
        if (profile?.chainId === 97 && profile.projects && typeof profile.projects === 'object' && !Array.isArray(profile.projects)) {
            return profile;
        }
    } catch {
        // The caller displays the unavailable state.
    }
}
