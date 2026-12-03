// ==UserScript==
// @name         OpenReview Quicklook
// @namespace    https://github.com/ZaitianWang/openview_quicklook
// @version      1.6.0
// @description  Quickly summarize review scores and decisions on OpenReview.
// @author       OpenReview Quicklook contributors
// @homepageURL  https://github.com/ZaitianWang/openview_quicklook
// @supportURL   https://github.com/ZaitianWang/openview_quicklook/issues
// @match        https://openreview.net/forum*
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @connect      api2.openreview.net
// @connect      api.openreview.net
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const API2_HOST = 'https://api2.openreview.net';
    const API1_HOST = 'https://api.openreview.net';
    const SUMMARY_CLASS = 'oql-summary';
    const STYLE_ID = 'oql-summary-style';
    const REQUEST_TIMEOUT_MS = 20000;
    const RATING_FIELDS = [
        'rating',                  // NeurIPS, ICML, ICLR 2025+, etc.
        'recommendation',          // ICLR 2023 and 2024
        'preliminary_rating',      // ACM MM
        'overall_assessment',      // ACL Rolling Review (ARR)
        'overall_recommendation',  // CVPR
        'final_rating'
    ];
    const RENDERED_RATING_LABELS = [
        'Rating',
        'Recommendation',
        'Preliminary Rating',
        'Overall Assessment',
        'Overall Recommendation',
        'Final Rating'
    ];

    let refreshTimer = null;
    let domRefreshTimer = null;
    let refreshSequence = 0;
    let lastHref = window.location.href;

    function addStyle(css) {
        if (typeof GM_addStyle === 'function') {
            GM_addStyle(css);
            return;
        }

        if (document.getElementById(STYLE_ID)) {
            return;
        }
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
    }

    function requestJson(url) {
        return new Promise((resolve, reject) => {
            const handleResponse = (status, responseText) => {
                if (status < 200 || status >= 300) {
                    reject(new Error(`OpenReview API returned HTTP ${status}`));
                    return;
                }

                try {
                    resolve(JSON.parse(responseText));
                } catch (error) {
                    reject(new Error(`Could not parse OpenReview API response: ${error.message}`));
                }
            };

            if (typeof GM_xmlhttpRequest === 'function') {
                GM_xmlhttpRequest({
                    method: 'GET',
                    url,
                    headers: { Accept: 'application/json' },
                    timeout: REQUEST_TIMEOUT_MS,
                    anonymous: false,
                    onload(response) {
                        handleResponse(response.status, response.responseText);
                    },
                    onerror() {
                        reject(new Error(`Request failed: ${url}`));
                    },
                    ontimeout() {
                        reject(new Error(`Request timed out: ${url}`));
                    }
                });
                return;
            }

            fetch(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                credentials: 'include'
            })
                .then(response => response.text().then(text => handleResponse(response.status, text)))
                .catch(reject);
        });
    }

    async function fetchForumNotes(forumId) {
        const encodedForumId = encodeURIComponent(forumId);
        let api2Error = null;

        try {
            const data = await requestJson(`${API2_HOST}/notes?forum=${encodedForumId}`);
            if (data && Array.isArray(data.notes) && data.notes.length > 0) {
                return data.notes;
            }
        } catch (error) {
            api2Error = error;
        }

        try {
            const data = await requestJson(`${API1_HOST}/notes?forum=${encodedForumId}`);
            return data && Array.isArray(data.notes) ? data.notes : [];
        } catch (error) {
            if (api2Error) {
                console.warn('[OpenReview Quicklook] API v2 failed:', api2Error);
            }
            throw error;
        }
    }

    function getFieldValue(content, fieldName) {
        const field = content ? content[fieldName] : null;
        if (field == null) {
            return null;
        }
        return typeof field === 'object' && 'value' in field ? field.value : field;
    }

    function extractRatingValue(rawRating) {
        if (typeof rawRating === 'number') {
            return rawRating.toString();
        }
        if (typeof rawRating !== 'string') {
            return null;
        }

        const ratingText = rawRating.trim();
        // Most venues use "8: description"; ACL ARR uses "2.5 = Borderline Findings".
        const numericMatch = ratingText.match(/^(-?\d+(?:\.\d+)?)(?=\s*(?:[:=\-–—]|$))/);
        if (numericMatch != null) {
            return numericMatch[1];
        }

        const labelMatch = ratingText.match(/^(.*?)\s*(?::|=)/);
        return labelMatch != null ? labelMatch[1] : ratingText;
    }

    function getReviewRating(content) {
        for (const field of RATING_FIELDS) {
            const value = getFieldValue(content, field);
            if (value != null) {
                return value;
            }
        }
        return null;
    }

    function getInvitationIds(note) {
        const ids = [];
        if (Array.isArray(note && note.invitations)) {
            ids.push(...note.invitations);
        }
        if (note && typeof note.invitation === 'string') {
            ids.push(note.invitation);
        }
        return ids.filter(id => typeof id === 'string');
    }

    function hasInvitationType(note, type) {
        return getInvitationIds(note).some(invitation => invitation.toLowerCase().includes(type));
    }

    function compareNotesNewestFirst(a, b) {
        const aNumber = Number(a && a.number);
        const bNumber = Number(b && b.number);
        if (Number.isFinite(aNumber) && Number.isFinite(bNumber) && aNumber !== bNumber) {
            return bNumber - aNumber;
        }
        const aDate = Number(a && (a.tcdate || a.cdate || a.mdate)) || 0;
        const bDate = Number(b && (b.tcdate || b.cdate || b.mdate)) || 0;
        return bDate - aDate;
    }

    function selectForumReplies(notes, forumId) {
        const replies = notes.filter(note => note && note.replyto === forumId);
        return {
            reviews: replies
                .filter(note => hasInvitationType(note, 'official_review'))
                .sort(compareNotesNewestFirst),
            decisions: replies
                .filter(note => hasInvitationType(note, 'decision') && getFieldValue(note.content, 'decision') != null)
                .sort(compareNotesNewestFirst)
        };
    }

    function getReviewRows(reviews) {
        return reviews
            .map(review => {
                const rating = extractRatingValue(getReviewRating(review.content));
                return rating == null ? null : { noteId: review.id, rating };
            })
            .filter(Boolean);
    }

    function normalizeFieldLabel(text) {
        return String(text || '')
            .replace(/:\s*$/, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    function getRenderedField(noteElement, labels) {
        const contentContainer = noteElement.querySelector(':scope > .note-content-container')
            || noteElement.querySelector('.note-content-container');
        if (!contentContainer) {
            return null;
        }

        const normalizedLabels = new Set(labels.map(normalizeFieldLabel));
        const field = Array.from(contentContainer.querySelectorAll('.note-content-field'))
            .find(element => normalizedLabels.has(normalizeFieldLabel(element.textContent)));
        if (!field || !field.nextElementSibling) {
            return null;
        }
        return field.nextElementSibling.textContent.trim();
    }

    function getRenderedSummary(forumId) {
        const reviews = [];
        const decisions = [];

        document.querySelectorAll('.note[data-id]').forEach(noteElement => {
            if (!getForumId() || getForumId() !== forumId) {
                return;
            }

            const noteId = noteElement.getAttribute('data-id');
            const invitation = noteElement.querySelector('.invitation');
            const invitationText = invitation ? invitation.textContent.trim().toLowerCase() : '';
            const reviewRating = getRenderedField(noteElement, RENDERED_RATING_LABELS);
            const decision = getRenderedField(noteElement, ['Decision']);

            if (noteId && reviewRating != null
                && (invitationText.includes('official review') || !invitationText)) {
                reviews.push({ noteId, rating: extractRatingValue(reviewRating) });
            }
            if (noteId && decision != null
                && (invitationText.includes('decision') || !invitationText)) {
                decisions.push({ noteId, decision });
            }
        });

        return {
            rows: reviews.filter(review => review.rating != null),
            decision: decisions.length > 0 ? decisions[0].decision : null
        };
    }

    function calculateAverage(ratings) {
        if (ratings.length === 0) {
            return null;
        }
        const numericRatings = ratings.map(Number);
        if (!numericRatings.every(Number.isFinite)) {
            return null;
        }
        return numericRatings.reduce((sum, rating) => sum + rating, 0) / numericRatings.length;
    }

    function getForumId() {
        try {
            return new URL(window.location.href).searchParams.get('id');
        } catch (error) {
            return null;
        }
    }

    function clearSummary() {
        document.querySelectorAll(`.${SUMMARY_CLASS}`).forEach(summary => summary.remove());
    }

    function findNoteElement(noteId) {
        const note = Array.from(document.querySelectorAll('[data-id]'))
            .find(element => element.getAttribute('data-id') === noteId);
        return note || document.getElementById(`note_${noteId}`);
    }

    function scrollToNote(noteId) {
        const element = findNoteElement(noteId);
        if (!element) {
            return;
        }

        const top = element.getBoundingClientRect().top + window.scrollY - 75;
        window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' });
    }

    function createTextCell(className, text, colSpan) {
        const cell = document.createElement('td');
        cell.className = className;
        if (colSpan) {
            cell.colSpan = colSpan;
        }
        cell.textContent = text;
        return cell;
    }

    function renderSummary(rows, decision) {
        clearSummary();

        const summary = document.createElement('aside');
        summary.className = SUMMARY_CLASS;
        summary.setAttribute('aria-label', 'OpenReview review summary');

        const table = document.createElement('table');
        table.className = 'oql-summary-table';

        const headerRow = document.createElement('tr');
        const headerCell = document.createElement('td');
        headerCell.className = 'oql-center';
        headerCell.colSpan = 2;
        const headerLink = document.createElement('a');
        headerLink.href = 'https://github.com/weigq/openview_quicklook';
        headerLink.target = '_blank';
        headerLink.rel = 'noopener noreferrer';
        headerLink.textContent = 'Quick👀Look';
        headerCell.appendChild(headerLink);
        headerRow.appendChild(headerCell);
        table.appendChild(headerRow);

        rows.forEach((review, index) => {
            const row = document.createElement('tr');
            row.className = 'oql-review-row';
            row.tabIndex = 0;
            row.setAttribute('role', 'button');
            row.setAttribute('aria-label', `Jump to review ${index + 1}`);
            row.appendChild(createTextCell('oql-right', `R${index + 1}:`));
            row.appendChild(createTextCell('oql-center', review.rating));
            row.addEventListener('click', () => scrollToNote(review.noteId));
            row.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    scrollToNote(review.noteId);
                }
            });
            table.appendChild(row);
        });

        const average = calculateAverage(rows.map(review => review.rating));
        if (average != null) {
            const averageRow = document.createElement('tr');
            averageRow.className = 'oql-footer-row';
            averageRow.appendChild(createTextCell('oql-right', 'avg:'));
            averageRow.appendChild(createTextCell('oql-center', average.toFixed(2)));
            table.appendChild(averageRow);
        }

        if (decision != null) {
            const decisionRow = document.createElement('tr');
            decisionRow.className = 'oql-footer-row';
            decisionRow.appendChild(createTextCell('oql-center', decision, 2));
            table.appendChild(decisionRow);
        }

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'oql-toggle';
        toggle.textContent = '◀';
        toggle.title = 'Hide review summary';
        toggle.setAttribute('aria-expanded', 'true');
        toggle.addEventListener('click', () => {
            const collapsed = table.classList.toggle('oql-collapsed');
            toggle.textContent = collapsed ? '▶' : '◀';
            toggle.title = collapsed ? 'Show review summary' : 'Hide review summary';
            toggle.setAttribute('aria-expanded', String(!collapsed));
        });

        summary.appendChild(table);
        summary.appendChild(toggle);
        document.body.appendChild(summary);
    }

    async function refreshSummary() {
        refreshTimer = null;
        const forumId = getForumId();
        const sequence = ++refreshSequence;
        clearSummary();

        if (!forumId) {
            return;
        }

        try {
            const notes = await fetchForumNotes(forumId);
            if (sequence !== refreshSequence || getForumId() !== forumId) {
                return;
            }

            console.info(`[OpenReview Quicklook] Loaded ${notes.length} forum notes from the API.`);
            const { reviews, decisions } = selectForumReplies(notes, forumId);
            const rows = getReviewRows(reviews);
            const decision = decisions.length > 0
                ? getFieldValue(decisions[0].content, 'decision')
                : null;

            if (rows.length > 0) {
                console.info(`[OpenReview Quicklook] Displaying ${rows.length} review scores from the API.`);
                renderSummary(rows, decision);
                return;
            }
        } catch (error) {
            if (sequence === refreshSequence) {
                console.warn('[OpenReview Quicklook] Could not load forum notes:', error);
            }
        }

        if (sequence !== refreshSequence || getForumId() !== forumId) {
            return;
        }
        renderRenderedSummary();
    }

    function renderRenderedSummary() {
        const forumId = getForumId();
        if (!forumId || document.querySelector(`.${SUMMARY_CLASS}`)) {
            return;
        }

        const { rows, decision } = getRenderedSummary(forumId);
        if (rows.length === 0) {
            console.info('[OpenReview Quicklook] No review scores found in the API or rendered page yet.');
            return;
        }

        console.info(`[OpenReview Quicklook] Displaying ${rows.length} review scores from the rendered page.`);
        renderSummary(rows, decision);
    }

    function scheduleRefresh(delay = 250) {
        refreshSequence += 1;
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(refreshSummary, delay);
    }

    function handlePossibleNavigation() {
        if (window.location.href === lastHref) {
            return;
        }
        lastHref = window.location.href;
        clearSummary();
        scheduleRefresh(350);
    }

    function handleDomChange() {
        handlePossibleNavigation();
        if (window.location.href !== lastHref || document.querySelector(`.${SUMMARY_CLASS}`)) {
            return;
        }
        clearTimeout(domRefreshTimer);
        domRefreshTimer = setTimeout(renderRenderedSummary, 700);
    }

    addStyle(`
        .${SUMMARY_CLASS} {
            position: fixed;
            left: 0;
            top: 50%;
            z-index: 10000;
            padding: 4px 0;
            transform: translateY(-50%);
            font-family: inherit;
        }

        .oql-summary-table {
            width: max-content;
            min-width: 100px;
            border-collapse: collapse;
            color: #8c1b13;
            font-size: 16px;
            background: #f5f3f0;
            border-radius: 0 8px 8px 0;
            box-shadow: 0 0 6px 1px #bebebe;
            transition: transform 180ms ease;
        }

        .oql-summary-table.oql-collapsed {
            transform: translateX(-200%);
        }

        .oql-summary-table td {
            padding: 8px 10px;
        }

        .oql-summary-table .oql-right {
            font-size: 16px;
            text-align: right;
        }

        .oql-summary-table .oql-center {
            font-size: 16px;
            text-align: center;
        }

        .oql-summary-table tr:first-child {
            color: white;
            font-size: 20px;
            background: #8c1b13;
            border-bottom: 1px solid #8c1b134f;
        }

        .oql-summary-table tr:first-child td {
            border-top-right-radius: 8px;
        }

        .oql-summary-table tr:nth-child(n+2):hover td {
            background: #dedede;
        }

        .oql-summary-table .oql-footer-row {
            border-top: 1px solid #8c1b134f;
        }

        .oql-review-row {
            cursor: pointer;
            outline: none;
        }

        .oql-review-row:focus td {
            background: #dedede;
        }

        .oql-summary-table a {
            color: white;
            text-decoration: none;
        }

        .oql-summary-table a:hover {
            color: #d8eef5;
        }

        .oql-toggle {
            position: absolute;
            left: 3px;
            bottom: -25px;
            width: 24px;
            height: 24px;
            padding: 0;
            color: #8c1b13;
            font: 18px/22px sans-serif;
            background: transparent;
            border: 0;
            cursor: pointer;
        }

        .oql-toggle:focus-visible {
            border-radius: 4px;
            outline: 2px solid #3f6978;
        }
    `);

    console.info('[OpenReview Quicklook] Userscript loaded.', window.location.href);
    new MutationObserver(handleDomChange)
        .observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('popstate', handlePossibleNavigation);
    window.addEventListener('hashchange', handlePossibleNavigation);
    renderRenderedSummary();
    scheduleRefresh(0);
})();
