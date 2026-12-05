import {mountCopy} from './launchpad-copy.mjs';
import {directoryById, networkLink, publicLink, publicText} from './launchpad-directory.mjs';
import {readPublication} from './launchpad-publication.mjs';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const view = query.get('view') === 'space' ? 'space' : 'creator';
const isSpace = view === 'space';
const t = mountCopy(document);
const profile = await readPublication();
const directory = directoryById(profile?.directory);
const picker = $('network-project');
const status = $('network-project-status');
delete status.dataset.copy;
const requested = query.get('project');
const noSelection = document.createElement('option');
noSelection.value = '';
picker.append(noSelection);
for (const id of directory.keys()) {
    const option = document.createElement('option');
    option.value = id;
    picker.append(option);
}
picker.value = requested && directory.has(requested) ? requested : '';
$('network-context').hidden = !directory.size;
$('role-card').hidden = !isSpace;
if (isSpace) $('activity-row').remove();
$(view + '-tab').setAttribute('aria-current', 'page');

function setText(id, value) {
    $(id).textContent = value;
    $(id).hidden = !value;
}

function setLink(id, value, label) {
    const target = $(id);
    target.textContent = t('unlinked');
    const href = publicLink(value);
    if (!href) return;
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.textContent = t('openLink');
    anchor.setAttribute('aria-label', t(label));
    target.replaceChildren(anchor);
}

const kinds = {content: 'content', promotion: 'promotion', community: 'communityActivity'};
const statuses = new Set(['registered', 'inReview', 'approved', 'rejected']);

function render() {
    const locale = document.documentElement.lang;
    const text = value => publicText(value, locale);
    const project = directory.get(picker.value);
    const listing = project?.[view];
    const title = t(view + 'Network');
    setText('network-title', title);
    document.title = 'LQC ' + title;
    const profileLabel = isSpace ? 'spaceProfile' : 'profile';
    const linkLabel = isSpace ? 'community' : 'profileLink';
    setText('network-profile-title', t(profileLabel));
    setText('profile-link-label', t(linkLabel));
    noSelection.textContent = t('selectProject');
    for (const option of [...picker.options].slice(1)) {
        option.textContent = text(directory.get(option.value).title) || '#' + option.value;
    }
    setText('network-project-description', text(project?.description));
    const unresolved = query.has('project') && !directory.has(query.get('project'));
    setText('network-project-status', project ? '' : t(!profile ? 'unavailable' :
        unresolved ? 'projectUnlinked' : directory.size ? 'selectProject' : 'empty'));
    setText('profile-name', text(listing?.name) || t('unknown'));
    setText('profile-description', text(listing?.description));
    setLink('profile-link', isSpace ? project?.spaceCommunity : project?.creatorProfile, linkLabel);
    if (!isSpace) setLink('activity-link', project?.creatorActivity, 'activity');

    const rows = [];
    if (Array.isArray(listing?.contributions)) {
        for (const row of listing.contributions) {
            const heading = text(row?.title);
            if (!heading || !Object.hasOwn(kinds, row.kind) || !statuses.has(row.status)) continue;
            const item = document.createElement('li');
            const name = document.createElement('strong');
            const meta = document.createElement('span');
            name.textContent = heading;
            meta.textContent = t(kinds[row.kind]) + ' · ' + t(row.status);
            item.append(name, meta);
            rows.push(item);
        }
    }
    $('contribution-list').replaceChildren(...rows);
    $('contribution-placeholder').hidden = Boolean(rows.length);

    const id = project?.id;
    window.dispatchEvent(new CustomEvent('lqc:projectchange', {detail: id}));
    for (const tab of ['creator', 'space']) $(tab + '-tab').href = networkLink(tab, id);
    $('back-to-launchpad').href = id ? './launchpad.html?' + new URLSearchParams({project: id}) : './launchpad.html';
}

picker.addEventListener('change', () => {
    if (picker.value) query.set('project', picker.value);
    else query.delete('project');
    history.replaceState(null, '', '?' + query);
    render();
});
window.addEventListener('lqc:localechange', render);
render();
document.documentElement.dataset.networkReady = 'true';
