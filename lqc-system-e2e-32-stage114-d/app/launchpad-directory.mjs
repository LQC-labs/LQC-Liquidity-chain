const stages = {
    draft: ['draft', 'unknown'],
    submitted: ['submitted', 'pending'],
    approved: ['submitted', 'approved'],
    rejected: ['submitted', 'rejected'],
};

function formatDate(value, locale, unknown) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return unknown;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.replace('Z', '.000Z')) return unknown;
    return new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC'
    }).format(date) + ' UTC';
}

export function publicLink(value) {
    if (typeof value !== 'string') return;
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* Leave the link unconfirmed. */ }
}

export function directoryById(records) {
    const byId = new Map();
    if (Array.isArray(records)) {
        for (const record of records) {
            if (record && typeof record.id === 'string' && /^[1-9]\d{0,77}$/.test(record.id) &&
                Object.hasOwn(stages, record.stage) && !byId.has(record.id)) byId.set(record.id, record);
        }
    }
    return byId;
}

export function publicText(field, locale) {
    return typeof field?.[locale] === 'string' ? field[locale].trim() : '';
}

export function networkLink(view, project) {
    const query = new URLSearchParams({view});
    if (project) query.set('project', project);
    return './network.html?' + query;
}

export function mountDirectory(doc, records, t, unavailable = false) {
    const byId = directoryById(records);
    const $ = id => doc.getElementById(id);
    const picker = $('directory');
    const status = $('directory-status');
    delete status.dataset.copy;
    $('directory-label').hidden = !byId.size;
    const options = [...byId].map(([id]) => {
        const option = doc.createElement('option');
        option.value = id;
        picker.append(option);
        return option;
    });
    const requested = new URLSearchParams(doc.defaultView.location.search).get('project');
    if (requested && byId.has(requested)) picker.value = requested;
    for (const id of ['application-state', 'review-state', 'opens', 'closes', 'creator-profile', 'creator-activity', 'space-community']) {
        delete $(id).dataset.copy;
    }

    function render() {
        const locale = doc.documentElement.lang;
        const text = field => publicText(field, locale);
        for (const option of options) option.textContent = text(byId.get(option.value).title) || '#' + option.value;
        const record = byId.get(picker.value);
        status.hidden = Boolean(record);
        doc.defaultView.dispatchEvent(new CustomEvent('lqc:projectchange', {detail: record?.id}));
        for (const view of ['creator', 'space']) {
            const link = $(view + '-network');
            if (link) link.href = networkLink(view, record?.id);
        }
        status.textContent = t(unavailable ? 'unavailable' : 'empty');
        const description = text(record?.description);
        $('project-description').hidden = !description;
        $('project-description').textContent = description;
        const [application, review] = record ? stages[record.stage] : ['unknown', 'unknown'];
        $('application-state').textContent = t(application);
        $('review-state').textContent = t(review);
        const starts = record?.stage === 'approved' ? record.opensAt : undefined;
        const ends = record?.stage === 'approved' ? record.closesAt : undefined;
        const reversed = Date.parse(starts) >= Date.parse(ends);
        $('opens').textContent = formatDate(reversed ? undefined : starts, locale, t('unknown'));
        $('closes').textContent = formatDate(reversed ? undefined : ends, locale, t('unknown'));
        for (const [id, field, label] of [
            ['creator-profile', 'creatorProfile', 'profile'],
            ['creator-activity', 'creatorActivity', 'activity'],
            ['space-community', 'spaceCommunity', 'community'],
        ]) {
            const target = $(id);
            const url = publicLink(record?.[field]);
            target.textContent = t('unlinked');
            if (url) {
                const link = doc.createElement('a');
                link.href = url;
                link.textContent = t('openLink');
                link.setAttribute('aria-label', t(label));
                target.replaceChildren(link);
            }
        }
    }
    picker.addEventListener('change', render);
    doc.defaultView.addEventListener('lqc:localechange', render);
    render();
}
