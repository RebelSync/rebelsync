var state = { tab: "sync", boot: null, busy: false };
      var pollTimer = 0;
      var statusTimer = 0;
      function el(tag, text, className) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
      }
      function showError(err) {
        var banner = document.getElementById("banner");
        banner.hidden = false;
        banner.textContent = err && err.message ? err.message : String(err || "Something went wrong.");
      }
      function clearError() {
        var banner = document.getElementById("banner");
        banner.hidden = true;
        banner.textContent = "";
      }
      function call(name, a, b) {
        return new Promise(function (resolve, reject) {
          if (window.RS_RPC) {
            window.RS_RPC(name, a, b).then(resolve, reject);
            return;
          }
          if (!window.google || !google.script || !google.script.run) {
            reject(new Error("This page is not running inside RebelSync."));
            return;
          }
          var runner = google.script.run.withSuccessHandler(resolve).withFailureHandler(function (err) {
            reject(new Error(err && err.message ? err.message : "The request failed."));
          });
          if (a === undefined) runner[name]();
          else if (b === undefined) runner[name](a);
          else runner[name](a, b);
        });
      }
      // 0.3.9: a run this page started that paused with work left continues
      // right away instead of waiting for the resume trigger (~90 s). Stops on
      // "busy" (the trigger has the lock), on any error, or after 40 steps;
      // the server-side trigger stays armed as the backstop.
      function continueRun(next, left) {
        if (!next || next.busy || !next.more || !(left > 0) || state.continuing) return;
        state.continuing = true;
        call("apiContinueSync").then(function (after) {
          state.continuing = false;
          applyBoot(after);
          continueRun(after, left - 1);
        }).catch(function () {
          state.continuing = false;
        });
      }
      // 0.3.10: Sync now / automatic sync show "Starting sync…" and disable the
      // button before the first server round-trip (same idea as startPreview).
      function startSync(reason) {
        if (state.busy || state.syncStarting) return false;
        clearError();
        retireProgressNotice();
        state.busy = true;
        state.syncStarting = true;
        render();
        var req = reason === undefined ? call("apiSyncNow") : call("apiSyncNow", reason);
        req.then(function (next) {
          state.busy = false;
          state.syncStarting = false;
          if (next && next.busy) {
            applyBoot(next);
            return;
          }
          applyBoot(next);
          continueRun(next, 40);
        }).catch(function (err) {
          state.busy = false;
          state.syncStarting = false;
          state.suppressProgress = false;
          render();
          showError(err);
        });
        return true;
      }
      function applyBoot(boot) {
        state.suppressProgress = false;
        if (boot && boot.busy) {
          state.syncStarting = false;
          if (state.boot) {
            var progress = {};
            var prior = state.boot.progress || {};
            Object.keys(prior).forEach(function (key) { progress[key] = prior[key]; });
            Object.keys(boot.progress || {}).forEach(function (key) { progress[key] = boot.progress[key]; });
            progress.status = "running";
            progress.message = boot.message || progress.message || "Sync is already running.";
            state.boot.progress = progress;
            if (Array.isArray(boot.accounts)) state.boot.accounts = boot.accounts;
            if (boot.move) state.boot.move = boot.move;
          }
          render();
          if (state.boot) watch(state.boot);
          return;
        }
        state.boot = boot;
        // 0.3.11 UI: a stopped run shows in the status card on the Sync tab;
        // the banner carries it only on the other tabs.
        var progressNote = visibleProgressMessage(boot);
        if (state.tab !== "sync" && boot.progress && boot.progress.status === "error" && progressNote) showError({ message: progressNote });
        else clearError();
        settleProgress(boot);
        render();
        watch(boot);
        armStatusRefresh();
      }
      var pollGen = 0;
      function ownerAddress(boot) {
        if (!boot) return "";
        if (boot.ownerEmail) return boot.ownerEmail;
        if (boot.email) return boot.email;
        var accounts = boot.accounts || [];
        var i;
        for (i = 0; i < accounts.length; i++) {
          if (accounts[i] && accounts[i].role === "primary" && accounts[i].email) return accounts[i].email;
        }
        return "";
      }
      function renderOwner(boot) {
        var owner = document.getElementById("owner");
        if (!owner) return;
        var address = ownerAddress(boot);
        owner.textContent = "";
        if (!address) {
          owner.hidden = true;
          return;
        }
        owner.hidden = false;
        owner.appendChild(el("strong", address));
        owner.appendChild(document.createTextNode(" · main account"));
        // The hosted page has a Switch account button; the Apps Script page does not.
        if (!document.getElementById("switch-account")) owner.appendChild(el("span", "Not you? Sign out of Google and reopen RebelSync.", "owner-hint"));
      }
      function watch(boot) {
        pollGen++;
        var gen = pollGen;
        if (pollTimer) clearTimeout(pollTimer);
        if (!syncStillRunning(boot.progress, boot)) return;
        function tick() {
          call("apiProgress").then(function (progress) {
            if (gen !== pollGen || !state.boot) return;
            applyPoll(state.boot, progress);
            settleProgress(state.boot);
            render();
            if (!syncStillRunning(progress, state.boot)) call("apiBootstrap").then(applyBoot).catch(showError);
            else pollTimer = setTimeout(tick, 2000);
          }).catch(function (err) {
            if (gen !== pollGen) return;
            showError(err);
            pollTimer = setTimeout(tick, 4000);
          });
        }
        // 0.3.10: first progress poll right away (was a 2 s wait).
        tick();
      }
      function appendMovePanel(parent, boot) {
        var move = (boot && boot.move) || {};
        if (move.finished) {
          if (move.targetEmail) parent.appendChild(el("p", "This account no longer syncs. Open RebelSync in " + move.targetEmail + ", add your other accounts there, then choose I changed or lost my main account in Help. Nothing was deleted."));
          else parent.appendChild(el("p", "This account no longer syncs. Your other RebelSync main account keeps syncing. Nothing was deleted."));
          var again = el("button", "Sync from this account again", "ghost");
          again.type = "button";
          again.addEventListener("click", function () {
            state.busy = true;
            call("apiCancelMove").then(function (next) { state.busy = false; state.moving = false; applyBoot(next); }).catch(function (err) { state.busy = false; showError(err); });
          });
          parent.appendChild(again);
          return;
        }
        if (!state.moving) return;
        parent.appendChild(el("p", "Pick the new main account. This account stops syncing now. Nothing is deleted.", "muted"));
        var picks = el("div", null, "actions");
        (boot.accounts || []).forEach(function (other) {
          if (!other || other.role === "primary") return;
          var pick = el("button", "Make " + (other.email || "this account") + " the main account", "ghost");
          pick.type = "button";
          pick.addEventListener("click", function () {
            state.busy = true;
            retireProgressNotice();
            call("apiPrepareMove", other.accountId).then(function (next) {
              state.busy = false;
              state.moving = false;
              applyBoot(next);
            }).catch(function (err) {
              state.busy = false;
              state.suppressProgress = false;
              showError(err);
            });
          });
          picks.appendChild(pick);
        });
        parent.appendChild(picks);
      }
      function accountLine(account, locked) {
        var row = el("li");
        var left = el("div");
        left.appendChild(el("strong", account.email || "Account"));
        var detail = account.role === "primary" ? "Main account" : "Connected";
        if (account.status === "reconnect") detail = "Needs reconnecting";
        else if (!account.baselined && account.status !== "reconnect") detail += " · not syncing yet";
        var line = el("div", null, "muted");
        line.appendChild(el("span", detail));
        // 0.3.12 UI: Disconnect is a small text link on the status line, with a confirm step.
        var canDrop = account.role !== "primary" && !locked;
        if (canDrop) {
          line.appendChild(el("span", " · "));
          var drop = el("button", "Disconnect", "inline-link");
          drop.type = "button";
          drop.setAttribute("aria-label", "Disconnect " + (account.email || "this account"));
          drop.setAttribute("aria-expanded", state.confirmDisconnect === account.accountId ? "true" : "false");
          drop.disabled = !!state.busy;
          drop.addEventListener("click", function () {
            state.confirmDisconnect = state.confirmDisconnect === account.accountId ? "" : account.accountId;
            render();
          });
          line.appendChild(drop);
        }
        left.appendChild(line);
        if (canDrop && state.confirmDisconnect === account.accountId) left.appendChild(disconnectConfirm(account));
        row.appendChild(left);
        if (account.status === "reconnect" && account.role !== "primary") {
          var reconnect = el("button", "Reconnect", "primary");
          reconnect.type = "button";
          reconnect.setAttribute("aria-label", "Reconnect " + (account.email || "this account"));
          reconnect.addEventListener("click", function () { startConnect(account.email || ""); });
          row.appendChild(reconnect);
        }
        return row;
      }
      function disconnectConfirm(account) {
        var box = el("div", null, "confirm");
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", "Confirm disconnect");
        box.appendChild(el("p", "Disconnect " + (account.email || "this account") + "? RebelSync stops syncing it and removes its access. Its contacts stay as they are. Adding it back later needs a new preview."));
        var actions = el("div", null, "actions");
        var yes = el("button", "Disconnect", "danger");
        yes.type = "button";
        yes.setAttribute("aria-label", "Yes, disconnect " + (account.email || "this account"));
        yes.disabled = !!state.busy;
        yes.addEventListener("click", function () {
          state.busy = true;
          state.confirmDisconnect = "";
          retireProgressNotice();
          render();
          call("apiDisconnect", account.accountId).then(function (boot) { state.busy = false; applyBoot(boot); }).catch(function (err) { state.busy = false; state.suppressProgress = false; showError(err); });
        });
        var no = el("button", "Cancel", "ghost");
        no.type = "button";
        no.addEventListener("click", function () { state.confirmDisconnect = ""; render(); });
        actions.appendChild(yes);
        actions.appendChild(no);
        box.appendChild(actions);
        return box;
      }
      // Account rows, the reconnect note, and Add Google account. Used by the
      // setup card (step 1) and by the Accounts card after the first approval.
      function appendAccountRows(parent, boot, locked) {
        var accounts = boot.accounts || [];
        var list = el("ul", null, "plain");
        accounts.forEach(function (account) { list.appendChild(accountLine(account, locked)); });
        if (!accounts.length) list.appendChild(el("li", "No account yet."));
        parent.appendChild(list);
        if (accounts.some(function (account) { return account.status === "reconnect"; })) {
          parent.appendChild(el("p", "Access was revoked or the password changed. Click Reconnect to sign in again. For the main account, reopen RebelSync and sign in again with that account.", "muted"));
        }
        if (!boot.configured) {
          parent.appendChild(el("p", "Before another account can connect, add RS_CLIENT_ID and RS_CLIENT_SECRET in the script properties. The redirect URI is " + boot.relayRedirect + ".", "muted"));
        }
        var add = el("button", "Add Google account", accounts.length < 2 ? "primary" : "ghost");
        add.type = "button";
        add.disabled = !!(state.busy || !boot.configured || state.handoff || locked);
        add.addEventListener("click", function () { startConnect(""); });
        var row = el("div", null, "actions");
        row.appendChild(add);
        parent.appendChild(row);
      }
      function previewButtonLabel(boot, phase) {
        if (phase === "preview_ready") return "Preview again";
        var fresh = (boot.accounts || []).some(function (account) {
          return account.status === "ok" && !account.baselined && account.role !== "primary";
        });
        if (boot.approved && fresh) return "Preview the new account";
        return "Preview sync";
      }
      function accountNeedsReconnect(boot) {
        return (boot && boot.accounts || []).some(function (account) { return account && account.status === "reconnect"; });
      }
      // A stored "Reconnect …" line is only valid while an account row still says so.
      function visibleProgressMessage(boot) {
        var progress = (boot && boot.progress) || {};
        var message = progress.message || "";
        if (!accountNeedsReconnect(boot) && /^Reconnect\b/.test(message)) return "";
        return message;
      }
      function zoneLabel(date) {
        try {
          var parts = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(date || new Date());
          var i;
          for (i = 0; i < parts.length; i++) {
            if (parts[i].type === "timeZoneName" && parts[i].value) return parts[i].value;
          }
        } catch (err) {}
        return "";
      }
      function formatWhen(iso) {
        var ms = Date.parse(iso);
        if (!(ms > 0)) return "";
        var when = new Date(ms);
        var text = when.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
        var zone = zoneLabel(when);
        return zone ? text + " " + zone : text;
      }
      var TIP_URL = "https://buy.stripe.com/fZu8wR1AwcIcf9N00M3Je00";
      function tipSeen() {
        try { return localStorage.getItem("rs_tip_seen") === "1"; } catch (e) { return true; }
      }
      function appendTipLine(parent) {
        if (state.tipShown === false || (state.tipShown !== true && tipSeen())) return;
        state.tipShown = true;
        try { localStorage.setItem("rs_tip_seen", "1"); } catch (e) {}
        var line = el("p", null, "muted tip-line");
        line.appendChild(document.createTextNode("RebelSync is free. If it saved you time, you can "));
        var a = el("a", "leave a tip");
        a.href = TIP_URL; a.target = "_blank"; a.rel = "noopener";
        line.appendChild(a);
        line.appendChild(document.createTextNode(". "));
        var x = el("button", "Hide", "tip-dismiss");
        x.type = "button";
        x.setAttribute("aria-label", "Hide tip message");
        x.addEventListener("click", function () { state.tipShown = false; line.remove(); });
        line.appendChild(x);
        parent.appendChild(line);
      }
      function lastCheckLine(boot) {
        if (!boot || !boot.lastSync) return "";
        return "Synced " + formatWhen(boot.lastSync);
      }
      function intervalPhrase(minutes) {
        if (minutes === 1440) return "every day";
        if (minutes === 10020) return "about once a week";
        return "every hour";
      }
      // One line for the schedule. The headline already says when it last synced.
      function autoSyncStatusLine(boot) {
        var auto = (boot && boot.autoSync) || {};
        var interval = boot && boot.settings && (boot.settings.intervalMinutes === 0 || boot.settings.intervalMinutes) ? boot.settings.intervalMinutes : 60;
        if (interval === 0) return "Syncs only when you click Sync now.";
        var next = auto.on && auto.nextRun ? " Next: about " + formatWhen(auto.nextRun) + "." : "";
        return "Syncs " + intervalPhrase(interval) + "." + next;
      }
      function retireProgressNotice() {
        state.suppressProgress = true;
        if (state.boot && state.boot.progress) {
          state.boot.progress.message = "";
          if (state.boot.progress.status === "running") state.boot.progress.status = "idle";
        }
      }
      function settleProgress(boot) {
        if (!boot || !boot.progress) return;
        if (syncStillRunning(boot.progress, boot)) return;
        if (boot.progress.status !== "error" && boot.progress.status !== "confirm") {
          boot.progress.message = "";
          if (boot.progress.status === "running") boot.progress.status = "idle";
        }
      }
      function progressNotice(boot) {
        if (state.suppressProgress) return "";
        var progress = (boot && boot.progress) || {};
        if (progress.status === "error" || progress.status === "confirm") return "";
        if (!syncStillRunning(progress, boot)) return "";
        return progress.message || "";
      }
      function pageVisible() {
        if (typeof document === "undefined") return true;
        if (document.hidden) return false;
        return document.visibilityState !== "hidden";
      }
      function armStatusRefresh() {
        if (statusTimer) clearTimeout(statusTimer);
        if (!pageVisible()) return;
        statusTimer = setTimeout(refreshAutoSyncStatus, 60000);
      }
      function refreshAutoSyncStatus() {
        if (statusTimer) clearTimeout(statusTimer);
        statusTimer = 0;
        if (!pageVisible() || !state.boot || state.busy || state.suppressProgress) {
          armStatusRefresh();
          return;
        }
        call("apiSyncStatus").then(function (snap) {
          if (!state.boot || state.suppressProgress) {
            armStatusRefresh();
            return;
          }
          applyStatus(state.boot, snap);
          render();
          armStatusRefresh();
        }).catch(function () {
          armStatusRefresh();
        });
      }
      function applyStatus(boot, snap) {
        if (!boot || !snap) return;
        if (snap.autoSync) boot.autoSync = snap.autoSync;
        if (snap.lastSync !== undefined) boot.lastSync = snap.lastSync;
        if (snap.heartbeatStale != null) boot.heartbeatStale = !!snap.heartbeatStale;
        if (snap.everSynced != null) boot.everSynced = !!snap.everSynced;
        if (snap.phase) boot.phase = snap.phase;
        if (snap.progress) applyPoll(boot, snap.progress);
        settleProgress(boot);
      }
      function contactsBusyPhase(phase) {
        return phase === "preview_fetch" || phase === "preview_plan" || phase === "backup_fetch" || phase === "plan_apply" || phase === "apply" || phase === "delta_fetch" || phase === "delta_plan" || phase === "mint_token" || phase === "commit_token";
      }
      // Keep polling while saved state is still in a sync slice. A progress
      // property can say idle before that state is saved.
      function syncStillRunning(progress, boot) {
        var p = progress || {};
        var b = boot || {};
        if (p.status === "running") return true;
        var phase = p.phase || b.phase || "";
        return contactsBusyPhase(phase);
      }
      function applyPoll(boot, progress) {
        boot.progress = progress;
        if (progress.phase) boot.phase = progress.phase;
        boot.needsDeleteConfirm = progress.needsDeleteConfirm || 0;
        if (progress.preview) {
          boot.preview = progress.preview;
          boot.previewFresh = progress.previewFresh;
        }
      }
      // Full rows from apiPreviewDetails when loaded, else the preview's samples.
      function notLinkedRows(preview, lists) {
        var rows = [];
        if (lists && lists.unlinked) {
          lists.unlinked.forEach(function (row) {
            rows.push({ name: row.name, email: row.email, accountId: row.accountId, why: (row.reason || "could not be matched safely") + (row.outcome ? ". " + row.outcome : "") });
          });
          return rows;
        }
        var samples = (preview && preview.samples) || {};
        (samples.ambiguous || []).forEach(function (row) {
          rows.push({ name: row.name, email: row.email, accountId: row.accountId, why: row.reason || "matches more than one contact" });
        });
        (samples.held || []).forEach(function (row) {
          rows.push({ name: row.name, email: row.email, accountId: row.accountId, why: "same name in another account, left alone" });
        });
        return rows;
      }
      function emailOf(boot, accountId) {
        var found = (boot.accounts || []).filter(function (account) { return account.accountId === accountId; })[0];
        return found ? found.email : "another account";
      }
      function previewSummaryRows(boot) {
        var preview = boot.preview || {};
        var by = preview.byAccount || {};
        return (boot.accounts || []).filter(function (account) {
          return (preview.accountIds || []).indexOf(account.accountId) >= 0;
        }).map(function (account) {
          var row = by[account.accountId] || {};
          return { accountId: account.accountId, email: account.email, create: row.create || 0, fill: row.fill || 0, unlinked: row.unlinked || 0, separate: row.separate || 0 };
        });
      }
      function dismissedIds() {
        var out = [];
        Object.keys(state.dismissed || {}).forEach(function (cardKey) {
          (state.dismissed[cardKey] || []).forEach(function (id) { out.push(id); });
        });
        return out;
      }
      function loadPreviewLists(boot) {
        var at = boot.preview && boot.preview.at;
        if (!at || state.listsAt === at || state.listsLoading === at) return;
        state.listsLoading = at;
        call("apiPreviewDetails").then(function (lists) {
          state.listsLoading = "";
          if (lists && lists.busy) return;
          state.lists = lists || {};
          state.listsAt = at;
          state.dismissed = {};
          render();
        }).catch(function (err) {
          state.listsLoading = "";
          showError(err);
        });
      }
      function section(key, title, fill) {
        var box = el("details");
        if (state.openSections && state.openSections[key]) box.open = true;
        box.appendChild(el("summary", title));
        box.addEventListener("toggle", function () {
          state.openSections = state.openSections || {};
          state.openSections[key] = box.open;
        });
        fill(box);
        return box;
      }
      function reviewCard(boot, item) {
        var cardKey = item.accountId + "|" + item.resourceName;
        var off = !!(state.dismissed && state.dismissed[cardKey]);
        var card = el("div", null, "review-card" + (off ? " dismissed" : ""));
        card.appendChild(el("div", "Contact to modify: " + [item.name || "Unnamed", item.email || ""].filter(Boolean).join(" · ") + " in " + emailOf(boot, item.accountId), "muted"));
        var from = (item.from || []).map(function (id) { return emailOf(boot, id); }).join(", ");
        card.appendChild(el("strong", "Details to add" + (from ? " (from " + from + ")" : "")));
        var list = el("ul", null, "samples");
        (item.details || []).forEach(function (detail) { list.appendChild(el("li", detail.title + ": " + detail.text)); });
        card.appendChild(list);
        var toggle = el("button", off ? "Add these after all" : "Dismiss", "ghost");
        toggle.type = "button";
        toggle.addEventListener("click", function () {
          state.dismissed = state.dismissed || {};
          if (state.dismissed[cardKey]) delete state.dismissed[cardKey];
          else state.dismissed[cardKey] = (item.details || []).map(function (detail) { return detail.id; });
          render();
        });
        card.appendChild(toggle);
        return card;
      }
      function approveFirstSync() {
        if (state.busy || state.syncStarting) return;
        clearError();
        retireProgressNotice();
        state.busy = true;
        state.syncStarting = true;
        render();
        call("apiApprove", { dismissed: dismissedIds() }).then(function (next) {
          state.busy = false;
          state.syncStarting = false;
          state.dismissed = {};
          applyBoot(next);
          continueRun(next, 40);
        }).catch(function (err) {
          state.busy = false;
          state.syncStarting = false;
          state.suppressProgress = false;
          render();
          showError(err);
        });
      }
      function cancelPreview() {
        if (state.busy) return;
        state.busy = true;
        retireProgressNotice();
        render();
        call("apiCancelPreview").then(function (next) { state.busy = false; state.dismissed = {}; state.lists = null; state.listsAt = ""; applyBoot(next); }).catch(function (err) { state.busy = false; state.suppressProgress = false; render(); showError(err); });
      }
      // The first-sync decision: summary, then the action row, then full lists.
      function firstSyncApproved(boot) {
        return !!boot.approved;
      }
      // A preview the page will not show (older build, or a day old) counts as no preview.
      function livePhase(boot) {
        var phase = (boot && boot.phase) || "idle";
        if (phase === "preview_ready" && boot.previewFresh === false) return boot.approved ? "ready" : "idle";
        return phase;
      }
      function setupNeeded(boot, phase, needsReconnect) {
        if (needsReconnect || !boot.needsPreview) return false;
        if (phase === "needs_delete_confirm") return false;
        if (contactsBusyPhase(phase) && phase !== "preview_fetch" && phase !== "preview_plan") return false;
        return !(boot.preview && phase === "preview_ready");
      }


      function okAccountCount(boot) {
        return (boot.accounts || []).filter(function (account) { return account && account.status === "ok"; }).length;
      }
      function appendPreviewControls(parent, boot, phase, progress, running) {
        var enough = okAccountCount(boot) >= 2;
        var bar = el("div", null, "decision-bar");
        var actions = el("div", null, "actions");
        var preview = el("button", running ? (state.previewStarting ? "Starting preview…" : "Previewing…") : previewButtonLabel(boot, phase), "primary");
        preview.type = "button";
        preview.id = "previewSync";
        preview.disabled = state.busy || running || !enough;
        preview.addEventListener("click", function () {
          if (preview.disabled) return;
          preview.disabled = true;
          startPreview();
        });
        actions.appendChild(preview);
        bar.appendChild(actions);
        var note = running ? (progressNotice(boot) || "Reading your accounts.") + " Nothing is written during a preview." : (enough ? "Nothing is written until you approve." : "Add another Google account first.");
        var line = el("p", note, "muted");
        line.setAttribute("role", "status");
        bar.appendChild(line);
        if (running && progress && progress.total) {
          var meter = document.createElement("progress");
          meter.max = progress.total;
          meter.value = progress.done || 0;
          meter.setAttribute("aria-label", "Preview progress");
          bar.appendChild(meter);
        }
        parent.appendChild(bar);
      }
      // Before the first approval: numbered steps at the top of the page.
      // With an approved sync and a new account: just the preview step.
      function renderSetupPanel(root, boot, phase, progress) {
        var running = (progress && progress.status === "running") || state.previewStarting;
        var panel = el("section", null, "card decision");
        if (boot.approved) {
          panel.appendChild(el("h2", "Add the new account"));
          panel.appendChild(el("p", "Preview what changes for the new account before anything is written.", "muted"));
          appendPreviewControls(panel, boot, phase, progress, running);
          root.appendChild(panel);
          return;
        }
        panel.appendChild(el("h2", "Set up the first sync"));
        var steps = el("ol", null, "steps");
        var one = el("li", null, okAccountCount(boot) >= 2 ? "done" : "");
        one.appendChild(el("h3", "Add your other Google accounts"));
        one.appendChild(el("p", "Google opens a sign-in window for each one.", "muted"));
        appendAccountRows(one, boot, running);
        steps.appendChild(one);
        var two = el("li");
        two.appendChild(el("h3", "Preview the first sync"));
        appendPreviewControls(two, boot, phase, progress, running);
        steps.appendChild(two);
        panel.appendChild(steps);
        root.appendChild(panel);
      }
      function renderDecisionPanel(root, boot) {
        var preview = boot.preview || {};
        var counts = preview.counts || {};
        var lists = state.listsAt === preview.at ? state.lists || {} : null;
        loadPreviewLists(boot);
        var panel = el("section", null, "card decision");
        panel.appendChild(el("h2", "Review the first sync"));
        panel.appendChild(el("p", "Adds missing contacts and missing details. Nothing is deleted or overwritten, and every account is backed up to your Drive first."));
        panel.appendChild(el("p", "After this first sync, edits and deletions sync across your accounts. Deleted contacts can be restored for a year."));
        var table = el("table");
        var head = el("tr");
        [["Account", ""], ["Contacts to add", "num"], ["Contacts getting details", "num"], ["Not linked", "num"]].forEach(function (col) {
          var th = el("th", col[0], col[1]);
          th.setAttribute("scope", "col");
          head.appendChild(th);
        });
        table.appendChild(head);
        previewSummaryRows(boot).forEach(function (row) {
          var tr = el("tr");
          // Let a long address wrap after the @ on narrow screens.
          var who = el("td");
          var at = String(row.email || "").indexOf("@");
          if (at > 0) {
            who.appendChild(el("span", row.email.slice(0, at)));
            who.appendChild(document.createElement("wbr"));
            who.appendChild(el("span", row.email.slice(at)));
          } else who.textContent = row.email || "";
          tr.appendChild(who);
          tr.appendChild(el("td", String(row.create), "num"));
          tr.appendChild(el("td", String(row.fill), "num"));
          tr.appendChild(el("td", String(row.unlinked), "num"));
          table.appendChild(tr);
        });
        panel.appendChild(table);
        var bar = el("div", null, "decision-bar");
        var actions = el("div", null, "actions");
        var dismissedCount = dismissedIds().length;
        var approveBusy = !!(state.syncStarting || state.busy);
        var approve = el("button", approveBusy ? "Syncing…" : "Approve and sync" + (dismissedCount ? " (" + dismissedCount + " detail" + (dismissedCount === 1 ? "" : "s") + " dismissed)" : ""), "primary" + (approveBusy ? " syncing" : ""));
        approve.type = "button";
        approve.id = "approveSync";
        approve.disabled = approveBusy;
        approve.addEventListener("click", approveFirstSync);
        actions.appendChild(approve);
        var cancel = el("button", "Don't sync", "ghost");
        cancel.type = "button";
        cancel.disabled = state.busy;
        cancel.addEventListener("click", cancelPreview);
        actions.appendChild(cancel);
        var again = el("button", state.previewStarting ? "Starting preview…" : "Preview again", "linkish");
        again.type = "button";
        again.disabled = state.busy;
        again.addEventListener("click", function () {
          if (again.disabled) return;
          again.disabled = true;
          startPreview();
        });
        actions.appendChild(again);
        bar.appendChild(actions);
        bar.appendChild(el("p", "Copies are labeled \u201cRebelSync from <account>\u201d.", "muted"));
        panel.appendChild(bar);
        if (!lists) {
          panel.appendChild(el("p", state.listsLoading ? "Loading the full lists…" : "The full lists load here.", "muted"));
          root.appendChild(panel);
          return;
        }
        var fill = lists.fill || [];
        panel.appendChild(section("fill", "Details to add to existing contacts (" + fill.length + ")", function (box) {
          box.appendChild(el("p", "Dismiss a card to leave that contact as it is, now and in later syncs. Contacts that gain details are labeled \u201cRebelSync filled from <account>\u201d, and each detail is listed in the history spreadsheet.", "muted"));
          var all = el("button", "Add all details (clear dismissals)", "ghost");
          all.type = "button";
          all.addEventListener("click", function () { state.dismissed = {}; render(); });
          box.appendChild(all);
          fill.forEach(function (item) { box.appendChild(reviewCard(boot, item)); });
        }));
        var creates = lists.create || [];
        panel.appendChild(section("create", "Contacts to add (" + creates.length + ")", function (box) {
          var list = el("ul", null, "samples");
          creates.forEach(function (row) {
            list.appendChild(el("li", [row.name || "Unnamed", row.email || "", "to " + emailOf(boot, row.accountId), row.from ? "from " + emailOf(boot, row.from) : ""].filter(Boolean).join(" · ")));
          });
          box.appendChild(list);
        }));
        var unlinked = notLinkedRows(preview, lists);
        panel.appendChild(section("unlinked", "Not linked (" + unlinked.length + ")", function (box) {
          box.appendChild(el("p", "These match more than one contact in another account by email or phone, so RebelSync can't tell which one they are and leaves them alone. To include one, merge the duplicate in Google Contacts (Merge & fix), then start over in Settings and preview again.", "muted"));
          var list = el("ul", null, "samples");
          unlinked.forEach(function (row) {
            list.appendChild(el("li", [row.name || "Unnamed", row.email || "", "in " + emailOf(boot, row.accountId), row.why || ""].filter(Boolean).join(" · ")));
          });
          box.appendChild(list);
        }));
        var separate = lists.separate || [];
        if (separate.length) {
          panel.appendChild(section("separate", "Similar, but copied as separate contacts (" + separate.length + ")", function (box) {
            box.appendChild(el("p", "These look like a contact in another account, such as one with the same name, but RebelSync can't be sure they're the same person, so it copies them as separate contacts. If any are the same person, merge them once in Google Contacts (Merge & fix) in any one account, and RebelSync updates your other accounts on the next sync.", "muted"));
            var list = el("ul", null, "samples");
            separate.forEach(function (row) {
              list.appendChild(el("li", [row.name || "Unnamed", row.email || "", "in " + emailOf(boot, row.accountId), row.reason || ""].filter(Boolean).join(" · ")));
            });
            box.appendChild(list);
          }));
        }
        if (counts.needsDeleteConfirm) panel.appendChild(el("p", counts.needsDeleteConfirm + " deletes wait for your OK.", "muted"));
        root.appendChild(panel);
      }
      function startPreview() {
        if (state.busy || state.previewStarting) return false;
        clearError();
        retireProgressNotice();
        state.busy = true;
        state.previewStarting = true;
        render();
        call("apiPreview").then(function (next) {
          state.busy = false;
          state.previewStarting = false;
          applyBoot(next);
          continueRun(next, 40);
        }).catch(function (err) {
          state.busy = false;
          state.previewStarting = false;
          render();
          showError(err);
        });
        return true;
      }
      function skippedLine(skipped) {
        var contacts = (skipped && skipped.contacts) || 0;
        var groups = (skipped && skipped.groups) || 0;
        if (!contacts && !groups) return "";
        var parts = [];
        if (contacts) parts.push(contacts + " contact" + (contacts === 1 ? "" : "s") + " Google would not accept");
        if (groups) parts.push(groups + " label assignment" + (groups === 1 ? "" : "s"));
        return "Skipped in the last run: " + parts.join(" and ") + ". Everything else continued. The History sheet lists skipped contacts.";
      }
      function sampleList(title, rows, total) {
        if (!rows || !rows.length) return null;
        var block = el("div");
        block.appendChild(el("h3", total && total > rows.length ? title + " (showing " + rows.length + " of " + total + ")" : title));
        var list = el("ul", null, "samples");
        rows.forEach(function (row) {
          var bits = [row.name || "Unnamed", row.email || "", row.why || ""].filter(Boolean).join(" · ");
          list.appendChild(el("li", bits));
        });
        block.appendChild(list);
        return block;
      }
      // 0.3.11 UI: one column. Setup or decision card first (before approval),
      // then one status card with Sync now, then Accounts. Settings, reset, and
      // help live on the Settings tab.
      // 0.3.13e: another RebelSync main's stamps were found (boot.foreign).
      // Each message names the fix in one line; nothing waits.
      function renderMainsPanel(root, boot) {
        if (boot.move && boot.move.finished) {
          var stopped = el("section", null, "card");
          stopped.appendChild(el("h2", "Not syncing here"));
          appendMovePanel(stopped, boot);
          root.appendChild(stopped);
          return true;
        }
        var foreign = boot.foreign || {};
        var ids = Object.keys(foreign);
        if (!ids.length) return false;
        var me = ownerAddress(boot) || "this account";
        if (foreign.primary !== undefined && !boot.approved) {
          var card = el("section", null, "card");
          card.appendChild(el("h2", "Already synced"));
          card.appendChild(el("p", "This account is already synced by another RebelSync main account. Open RebelSync there."));
          card.appendChild(mainsChoice("", false));
          var help = el("p", null, "muted");
          var link = el("a", "Changed or lost your main account? See Help.");
          link.href = "#";
          link.addEventListener("click", function (event) { event.preventDefault(); setTab("settings"); render(); });
          help.appendChild(link);
          card.appendChild(help);
          root.appendChild(card);
          return true;
        }
        ids.forEach(function (id) {
          var card = el("section", null, "card");
          var name = id === "primary" ? me : (foreign[id] || "A connected account");
          card.appendChild(el("h2", "Choose one main account"));
          card.appendChild(el("p", name + " is also synced by another RebelSync main account. Keep it here and the other main account stops at its next sync, or stop syncing it here."));
          card.appendChild(mainsChoice(id, true, me));
          root.appendChild(card);
        });
        return false;
      }
      function mainsChoice(accountId, canKeep, me) {
        var actions = el("div", null, "actions");
        function choose(choice) {
          state.busy = true;
          render();
          call("apiResolveMains", choice, choice === "other" ? "" : accountId).then(function (next) { state.busy = false; applyBoot(next); }).catch(function (err) { state.busy = false; showError(err); });
        }
        function add(label, kind, choice) {
          var button = el("button", label, kind);
          button.type = "button";
          button.disabled = !!state.busy;
          button.addEventListener("click", function () { choose(choice); });
          actions.appendChild(button);
        }
        if (canKeep) add("Keep syncing it from " + me, "primary", "keep");
        if (canKeep && accountId !== "primary") add("Stop syncing it here", "ghost", "drop");
        add("Stop syncing here", "ghost", "other");
        return actions;
      }
      function renderSync(root, boot) {
        if (renderMainsPanel(root, boot)) return;
        var phase = livePhase(boot);
        var progress = boot.progress || {};
        var needsReconnect = accountNeedsReconnect(boot);
        var progressMessage = visibleProgressMessage(boot);
        var syncApproved = firstSyncApproved(boot);
        var stopped = progress.status === "error" || phase === "error";
        var deciding = boot.preview && phase === "preview_ready" && boot.previewFresh !== false;
        var setup = !deciding && (setupNeeded(boot, phase, needsReconnect) ||
          (!syncApproved && !boot.approved && !needsReconnect && !stopped && !contactsBusyPhase(phase) && phase !== "needs_delete_confirm"));
        if (deciding) renderDecisionPanel(root, boot);
        else if (setup) renderSetupPanel(root, boot, phase, progress);
        var showStatus = (!deciding && !setup) || (setup && syncApproved) || stopped || needsReconnect;
        if (showStatus) renderStatusCard(root, boot, phase, progress, { needsReconnect: needsReconnect, progressMessage: progressMessage, syncApproved: syncApproved });
        if (!setup || boot.approved) renderAccountsCard(root, boot);
      }
      // 0.3.20: "Overdue" (amber) comes from the server's heartbeatStale flag
      // (a scheduled sync more than 60 minutes past due, rsHeartbeatStale_).
      // The page only displays it; apiSyncStatus refreshes it every minute.
      function agoPhrase(iso, nowMs) {
        var at = Date.parse(iso);
        if (!(at > 0)) return "";
        var mins = Math.max(0, Math.floor(((nowMs || Date.now()) - at) / 60000));
        function n(v, unit) { return v + " " + unit + (v === 1 ? "" : "s") + " ago"; }
        if (mins < 1) return "just now";
        if (mins < 60) return n(mins, "minute");
        var hours = Math.floor(mins / 60);
        if (hours < 48) return n(hours, "hour");
        return n(Math.floor(hours / 24), "day");
      }
      function renderStatusCard(root, boot, phase, progress, ctx) {
        var needsReconnect = ctx.needsReconnect;
        var progressMessage = ctx.progressMessage;
        var sync = el("section", null, "card status-card");
        var dot = "warn";
        var headline = "Add another Google account to start";
        var usedNotice = false;
        var overdue = false;
        if (needsReconnect) {
          dot = "bad";
          headline = progressMessage || "Reconnect an account to keep syncing";
        } else if (progress.status === "error" && progressMessage) {
          dot = "bad";
          headline = progressMessage;
        } else if (state.syncStarting) {
          dot = "warn";
          headline = "Starting sync…";
        } else if (state.previewStarting) {
          dot = "warn";
          headline = "Starting preview…";
        } else if (progress.status === "running") {
          dot = "warn";
          usedNotice = true;
          headline = progressNotice(boot) || "Syncing…";
        } else if (boot.heartbeatStale) {
          dot = "warn";
          overdue = true;
          headline = boot.lastSync ? "Overdue: last synced " + agoPhrase(boot.lastSync) : "Scheduled sync may not be running";
        } else if (phase === "needs_delete_confirm") {
          dot = "warn";
          headline = "A large delete needs your OK";
        } else if (boot.approved && !boot.needsPreview) {
          dot = "good";
          headline = lastCheckLine(boot) || "Sync is on";
        } else if (phase === "error") {
          dot = "bad";
          headline = "The last run stopped";
        } else if (boot.needsPreview && okAccountCount(boot) >= 2) {
          dot = "warn";
          headline = "Ready to preview";
        }
        var status = el("div", null, "status");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        status.appendChild(el("span", "", "dot " + dot));
        if (overdue) sync.setAttribute("data-state", "overdue");
        status.appendChild(el("span", headline));
        sync.appendChild(status);
        var notice = usedNotice ? "" : progressNotice(boot);
        if (notice && notice !== headline) sync.appendChild(el("p", notice, "muted"));
        if (progress.clientResume) sync.appendChild(el("p", "This check is still running. Keep this page open until it finishes. " + (boot.resumeError || "The follow-up timer could not be started.")));
        var skippedNote = skippedLine(boot.skipped);
        if (skippedNote) sync.appendChild(el("p", skippedNote, "muted"));
        if (progress.total) {
          var bar = document.createElement("progress");
          bar.max = progress.total;
          bar.value = progress.done || 0;
          bar.setAttribute("aria-label", "Sync progress");
          sync.appendChild(bar);
          sync.appendChild(el("p", (progress.done || 0) + " of " + progress.total, "muted"));
        }
        if (overdue) {
          sync.appendChild(el("p", "That is later than the schedule, so the scheduled sync may not be running. Sync now runs one right away.", "muted"));
        }
        var running = !!(state.syncStarting || progress.status === "running");
        var stopped = progress.status === "error" || phase === "error";
        var syncApproved = firstSyncApproved(boot);
        var autoLine = syncApproved && !running && !stopped ? autoSyncStatusLine(boot) : "";
        if (autoLine) {
          var auto = el("p", null, "muted");
          auto.appendChild(document.createTextNode(autoLine + " "));
          var change = el("button", "Change", "linkish");
          change.type = "button";
          change.setAttribute("aria-label", "Change how often RebelSync syncs");
          change.addEventListener("click", function () { setTab("settings"); render(); });
          auto.appendChild(change);
          sync.appendChild(auto);
        }
        if (boot.autoSync && boot.autoSync.error) {
          sync.appendChild(el("p", boot.autoSync.error));
          var retry = el("button", "Try again", "ghost");
          retry.type = "button";
          retry.addEventListener("click", function () {
            call("apiRepairTrigger").then(applyBoot).catch(showError);
          });
          sync.appendChild(retry);
        }
        if (phase === "needs_delete_confirm") {
          sync.appendChild(el("p", "RebelSync found " + (boot.needsDeleteConfirm || "many") + " deletes. They wait until you confirm. Google keeps trashed contacts for about 30 days, and RebelSync keeps a restore copy for a year."));
          sync.appendChild(el("p", "If you just merged duplicates in Google Contacts, this is expected: RebelSync removes the extra copies from your other accounts. Each one goes to Google Contacts trash and can be restored from the Deleted tab of the History sheet.", "muted"));
          var row = el("div", null, "actions");
          var yes = el("button", "Move them to trash", "danger");
          yes.type = "button";
          yes.addEventListener("click", function () { retireProgressNotice(); call("apiConfirmDeletes").then(applyBoot).catch(function (err) { state.suppressProgress = false; showError(err); }); });
          var no = el("button", "Keep the copies", "ghost");
          no.type = "button";
          no.addEventListener("click", function () { retireProgressNotice(); call("apiDismissDeletes").then(applyBoot).catch(function (err) { state.suppressProgress = false; showError(err); }); });
          row.appendChild(yes);
          row.appendChild(no);
          sync.appendChild(row);
        }
        // Sync now means nothing until a first sync is approved, including after
        // Start over. A stopped first run still gets Try again.
        var controls = el("div", null, "actions");
        var canSyncNow = (syncApproved || phase === "error") && progress.status !== "running" && !state.syncStarting;
        var syncingNow = !!(state.syncStarting || progress.status === "running");
        // Engine.js messages say "use Try again", matching this label.
        var nowLabel = syncingNow ? "Syncing…" : (phase === "error" ? "Try again" : "Sync now");
        var now = el("button", nowLabel, "primary" + (syncingNow ? " syncing" : ""));
        now.type = "button";
        now.disabled = state.busy || state.syncStarting || !canSyncNow;
        if (syncingNow) now.title = "A sync is already running";
        now.addEventListener("click", function () {
          if (now.disabled) return;
          startSync();
        });
        controls.appendChild(now);
        if (boot.sheetUrl) {
          var link = el("a", "History", "history-link");
          link.href = boot.sheetUrl;
          link.target = "_blank";
          link.rel = "noopener";
          link.setAttribute("aria-label", "Open the history spreadsheet");
          controls.appendChild(link);
        }
        if (syncApproved || phase === "error") sync.appendChild(controls);
        // The tip shows once, only in the idle state after a successful sync.
        var checked = lastCheckLine(boot);
        if (checked && boot.everSynced && !(boot.autoSync && boot.autoSync.error) && !running && !stopped && !needsReconnect) appendTipLine(sync);
        root.appendChild(sync);
      }
      function renderAccountsCard(root, boot) {
        var accounts = el("section", null, "card");
        accounts.appendChild(el("h2", "Accounts"));
        appendAccountRows(accounts, boot, false);
        root.appendChild(accounts);
      }
      function intervalChoices(boot) {
        if (boot.intervalChoices && boot.intervalChoices.length) return boot.intervalChoices;
        return [
          { value: 60, label: "1 hour (recommended)" },
          { value: 1440, label: "1 day" },
          { value: 10020, label: "1 week" },
          { value: 0, label: "Only when I click Sync now" },
        ];
      }

      function intervalSelect(boot) {
        var select = document.createElement("select");
        select.id = "intervalSelect";
        var current = boot.settings && (boot.settings.intervalMinutes === 0 || boot.settings.intervalMinutes) ? boot.settings.intervalMinutes : 60;
        intervalChoices(boot).forEach(function (choice) {
          var option = el("option", choice.label);
          option.value = String(choice.value);
          if (Number(choice.value) === Number(current)) option.selected = true;
          select.appendChild(option);
        });
        select.disabled = !!state.intervalSaving;
        select.addEventListener("change", function () {
          state.intervalSaving = true;
          state.intervalStatus = "Saving…";
          state.intervalValue = Number(select.value);
          retireProgressNotice();
          render();
          call("apiSaveSettings", {
            region: boot.settings && boot.settings.region,
            intervalMinutes: state.intervalValue,
          }).then(function (next) {
            if (next && next.busy) throw new Error("Sync is running. Try changing the interval again in a moment.");
            state.intervalSaving = false;
            state.intervalStatus = "Saved";
            applyBoot(next);
            setTimeout(function () { if (!state.intervalSaving) { state.intervalStatus = ""; render(); } }, 3000);
          }).catch(function (err) {
            state.intervalSaving = false;
            state.intervalStatus = "Not saved";
            state.suppressProgress = false;
            render();
            showError(err);
          });
        });
        var wrap = el("label", null, "field");
        wrap.setAttribute("for", "intervalSelect");
        wrap.appendChild(el("span", "How often to sync"));
        if (state.intervalSaving) select.value = String(state.intervalValue);
        wrap.appendChild(select);
        var status = el("span", state.intervalStatus || "", "muted");
        status.setAttribute("role", "status");
        wrap.appendChild(status);
        return wrap;
      }
      function renderDeleted(root) {
        var card = el("section", null, "card");
        card.appendChild(el("h2", "Deleted contacts"));
        var intro = el("p", "Contacts removed by a sync. You can restore each one for about a year.", "muted");
        card.appendChild(intro);
        var body = el("div");
        body.appendChild(el("p", "Loading…", "muted"));
        card.appendChild(body);
        root.appendChild(card);
        call("apiDeleted").then(function (result) {
          body.textContent = "";
          var entries = result.entries || [];
          if (!entries.length) {
            // 0.3.20: empty state.
            if (intro.parentNode === card && card.removeChild) card.removeChild(intro);
            var empty = el("div", null, "empty");
            empty.appendChild(el("h3", "Nothing deleted yet"));
            empty.appendChild(el("p", "If a sync ever removes a contact, you can restore it here for about a year."));
            body.appendChild(empty);
            return;
          }
          var list = el("ul", null, "plain");
          entries.forEach(function (entry) {
            var row = el("li");
            var left = el("div");
            left.appendChild(el("strong", entry.name || entry.email || "Contact"));
            left.appendChild(el("div", [entry.email || "", entry.accountEmail ? "deleted in " + entry.accountEmail : "", formatWhen(entry.deletedAt || "")].filter(Boolean).join(" · "), "muted"));
            row.appendChild(left);
            var button = el("button", entry.restoredAt ? "Restored" : entry.expired ? "Expired" : "Restore", "ghost");
            button.type = "button";
            button.setAttribute("aria-label", (entry.restoredAt ? "Restored " : entry.expired ? "Expired " : "Restore ") + (entry.name || entry.email || "contact"));
            button.disabled = !!(entry.restoredAt || entry.expired);
            button.addEventListener("click", function () {
              button.disabled = true;
              call("apiRestore", entry.entryId).then(function (result) {
              if (result && result.failed && result.failed.length) showError({ message: result.message });
              else clearError();
              render();
            }).catch(function (err) { button.disabled = false; showError(err); });
            });
            row.appendChild(button);
            list.appendChild(row);
          });
          body.appendChild(list);
        }).catch(function (err) {
          body.textContent = "";
          body.appendChild(el("p", err.message || "Could not load deleted contacts."));
        });
      }
      // Settings tab: how often (after the first approval), phone region, main
      // account, help, then start over / delete (collapsed).
      function renderSettings(root, boot) {
        var card = el("section", null, "card");
        card.appendChild(el("h2", "Settings"));
        if (firstSyncApproved(boot)) {
          var often = el("div", null, "settings-block");
          often.appendChild(intervalSelect(boot));
          card.appendChild(often);
        }
        appendRegionSetting(card, boot);
        appendUsageSetting(card, boot);
        var move = boot.move || {};
        var others = (boot.accounts || []).some(function (other) { return other && other.role !== "primary"; });
        if (others || move.finished) {
          var main = el("div", null, "settings-block");
          main.appendChild(el("h3", "Main account"));
          main.appendChild(el("p", (ownerAddress(boot) || "This account") + " runs the sync.", "muted"));
          if (others && !move.finished) {
            var change = el("button", state.moving ? "Cancel" : "Change main account", "ghost");
            change.type = "button";
            change.addEventListener("click", function () {
              state.moving = !state.moving;
              render();
            });
            main.appendChild(change);
          }
          appendMovePanel(main, boot);
          card.appendChild(main);
        }
        root.appendChild(card);
        renderAbout(root, boot);
        renderReset(root, boot);
      }
      // PHONE REGION (isolated so it can be dropped cleanly): delete this
      // function and its one call in renderSettings.
      function appendRegionSetting(parent, boot) {
        var block = el("div", null, "settings-block");
        var regionLabel = el("label", null, "field");
        regionLabel.setAttribute("for", "regionSelect");
        regionLabel.appendChild(el("span", "Phone region"));
        var region = document.createElement("select");
        region.id = "regionSelect";
        (boot.regions || ["US"]).forEach(function (code) {
          var option = el("option", code);
          option.value = code;
          if (boot.settings && boot.settings.region === code) option.selected = true;
          region.appendChild(option);
        });
        region.addEventListener("change", function () {
          call("apiSaveSettings", {
            region: region.value,
            intervalMinutes: boot.settings ? boot.settings.intervalMinutes : 60,
          }).then(applyBoot).catch(showError);
        });
        regionLabel.appendChild(region);
        block.appendChild(regionLabel);
        block.appendChild(el("p", "Used to read phone numbers that have no country code.", "muted"));
        parent.appendChild(block);
      }
      // 0.3.23: "Share anonymous usage statistics", on unless switched off.
      function appendUsageSetting(parent, boot) {
        var block = el("div", null, "settings-block");
        var row = el("label", null, "switch-row");
        row.setAttribute("for", "usageStatsSwitch");
        var text = el("span", null, "switch-text");
        text.appendChild(el("strong", "Share anonymous usage statistics"));
        text.appendChild(el("span", "Counts and timings only, never names, email addresses or contact details. Helps improve RebelSync. On by default.", "muted"));
        row.appendChild(text);
        var input = document.createElement("input");
        input.type = "checkbox";
        input.id = "usageStatsSwitch";
        input.className = "switch";
        input.setAttribute("role", "switch");
        input.checked = !(boot.settings && boot.settings.usageStats === false);
        input.addEventListener("change", function () {
          var on = input.checked;
          input.disabled = true;
          call("apiSaveSettings", {
            region: boot.settings && boot.settings.region,
            intervalMinutes: boot.settings ? boot.settings.intervalMinutes : 60,
            usageStats: on,
          }).then(applyBoot).catch(function (err) {
            input.checked = !on;
            input.disabled = false;
            showError(err);
          });
        });
        row.appendChild(input);
        block.appendChild(row);
        var more = el("p", null, "muted");
        var link = el("a", "What is shared");
        link.href = "https://rebelsync.com/privacy#usage-statistics";
        link.target = "_blank";
        link.rel = "noopener";
        more.appendChild(link);
        block.appendChild(more);
        parent.appendChild(block);
      }
      function renderReset(root, boot) {
        var box = el("details", null, "card danger-zone");
        box.appendChild(el("summary", "Start over or delete RebelSync data"));
        box.appendChild(el("h3", "Start contacts sync over"));
        box.appendChild(el("p", "Forgets which contacts are linked and the first-sync approval, so you preview and approve again. Contacts, accounts, settings, history, and backups stay.", "muted"));
        var resetConfirm = document.createElement("input");
        resetConfirm.type = "text";
        resetConfirm.placeholder = "Type RESET";
        resetConfirm.setAttribute("aria-label", "Type RESET to confirm");
        var resetButton = el("button", "Start contacts sync over", "ghost");
        resetButton.type = "button";
        resetButton.addEventListener("click", function () {
          if (state.busy) return;
          state.busy = true;
          resetButton.disabled = true;
          call("apiResetContacts", resetConfirm.value).then(function (next) {
            state.busy = false;
            clearError();
            setTab("sync");
            applyBoot(next);
          }).catch(function (err) {
            state.busy = false;
            resetButton.disabled = false;
            showError(err);
          });
        });
        box.appendChild(resetConfirm);
        var restartActions = el("div", null, "actions");
        restartActions.appendChild(resetButton);
        box.appendChild(restartActions);

        var dangerTitle = el("h3", "Delete RebelSync data");
        dangerTitle.style.marginTop = "20px";
        box.appendChild(dangerTitle);
        box.appendChild(el("p", "Removes the Drive folder, history, and connected-account tokens. Contacts already written stay in Google Contacts.", "muted"));
        var confirm = document.createElement("input");
        confirm.type = "text";
        confirm.placeholder = "Type DELETE";
        confirm.setAttribute("aria-label", "Type DELETE to confirm");
        var wipe = el("button", "Delete RebelSync data", "danger");
        wipe.type = "button";
        wipe.addEventListener("click", function () {
          call("apiDeleteAll", confirm.value).then(function (result) {
            clearError();
            root.textContent = "";
            var done = el("section", null, "card");
            done.appendChild(el("h2", "RebelSync data was removed"));
            done.appendChild(el("p", result.note || "Done."));
            var link = el("a", "Google account permissions");
            link.href = result.primaryRevokeUrl || "https://myaccount.google.com/permissions";
            link.target = "_blank";
            done.appendChild(link);
            root.appendChild(done);
          }).catch(showError);
        });
        box.appendChild(confirm);
        var actions = el("div", null, "actions");
        actions.appendChild(wipe);
        box.appendChild(actions);
        root.appendChild(box);
      }
      function renderAbout(root, boot) {
        var card = el("section", null, "card");
        card.appendChild(el("h2", "Help"));
        card.appendChild(el("p", "Your contact info never leaves your Google accounts."));
        var points = el("ul", null, "bullets");
        points.appendChild(el("li", "The first sync only adds missing contacts and missing details. After that, changes sync both ways. If two edits hit the same field, the newer one wins."));
        points.appendChild(el("li", "Photos are not synced."));
        card.appendChild(points);
        var links = el("p");
        var faq = el("a", "FAQ");
        faq.href = "https://rebelsync.com/faq";
        faq.target = "_blank";
        faq.rel = "noopener";
        links.appendChild(faq);
        links.appendChild(el("span", " · "));
        var mail = el("a", "support@rebelsync.com");
        mail.href = "mailto:support@rebelsync.com";
        links.appendChild(mail);
        card.appendChild(links);
        // Shown before a first sync, at a stop for another main, or once stopped.
        if (boot.approved === false || boot.foreign || (boot.move && boot.move.finished)) card.appendChild(takeoverDetails());
        card.appendChild(el("p", "Provided as is, without warranty. © 2026 Andrew Rebele. License FSL-1.1-ALv2, which becomes Apache-2.0 two years after each release.", "muted"));
        card.appendChild(el("p", "Version " + (boot.build || "unknown"), "muted"));
        var diag = el("button", "Copy a redacted diagnostic", "ghost");
        diag.type = "button";
        diag.addEventListener("click", function () {
          call("apiDiagnostics").then(function (report) {
            var pre = el("pre", JSON.stringify(report, null, 2), "diag");
            card.appendChild(pre);
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(pre.textContent);
          }).catch(showError);
        });
        card.appendChild(diag);
        root.appendChild(card);
      }
      // 0.3.13e: "I changed or lost my main account". Help page only, folded
      // away. The typed address only confirms; RebelSync cannot check it.
      function takeoverDetails() {
        var box = document.createElement("details");
        box.appendChild(el("summary", "I changed or lost my main account"));
        box.appendChild(el("p", "Only do this if you can no longer sign in to your main account, or you changed the main account to this one. It will stop syncing everywhere else."));
        box.appendChild(el("p", "This account becomes the main account. Add your other accounts here (one Google click each). The old main account stops at its next sync.", "muted"));
        var label = el("label", null, "field");
        label.setAttribute("for", "takeover-email");
        label.appendChild(el("span", "Type your old main account's address to confirm"));
        var input = document.createElement("input");
        input.type = "email";
        input.id = "takeover-email";
        input.autocomplete = "off";
        label.appendChild(input);
        box.appendChild(label);
        var go = el("button", "Make this account the main account", "danger");
        go.type = "button";
        go.addEventListener("click", function () {
          state.busy = true;
          call("apiTakeOverMain", input.value).then(function (next) { state.busy = false; applyBoot(next); }).catch(function (err) { state.busy = false; showError(err); });
        });
        var row = el("div", null, "actions");
        row.appendChild(go);
        box.appendChild(row);
        return box;
      }
      // 0.3.20: the tabs are a tablist; #main is the panel of the selected tab.
      function setTab(name) {
        state.tab = name;
        document.querySelectorAll("nav button").forEach(function (item) {
          var on = item.getAttribute("data-tab") === name;
          item.setAttribute("aria-selected", on ? "true" : "false");
          item.setAttribute("tabindex", on ? "0" : "-1");
          if (on) {
            var panel = document.getElementById("main");
            if (panel && panel.setAttribute) panel.setAttribute("aria-labelledby", item.id || "");
          }
        });
      }
      function render() {
        var boot = state.boot;
        renderOwner(boot);
        var main = document.getElementById("main");
        main.textContent = "";
        // Tabs appear after sign-in; Deleted only once a sync has run.
        var nav = document.querySelector("nav");
        if (nav) nav.hidden = !boot;
        if (boot && main.setAttribute) main.setAttribute("role", "tabpanel");
        var showDeleted = !!(boot && (boot.everSynced || boot.approved));
        var deletedTab = document.querySelector('nav button[data-tab="deleted"]');
        if (deletedTab) deletedTab.hidden = !showDeleted;
        var footerTip = document.getElementById("footer-tip");
        if (footerTip) footerTip.hidden = !(boot && boot.everSynced);
        if (!boot) {
          main.appendChild(el("p", "Opening your RebelSync…"));
          return;
        }
        if (state.tab === "deleted" && !showDeleted) setTab("sync");
        if (state.tab === "deleted") renderDeleted(main);
        else if (state.tab === "settings") renderSettings(main, boot);
        else renderSync(main, boot);
      }
      function startConnect(loginHint) {
        clearError();
        var popup = window.open("about:blank", "rsauth", "width=520,height=720");
        window.rsPopup = popup;
        call("apiStartConnect", loginHint || "").then(function (result) {
          if (!result || result.error || !result.authUrl) {
            try { if (popup) popup.close(); } catch (err) {}
            showError({ message: (result && result.error) || "Could not start the connection." });
            return;
          }
          state.connectState = result.state;
          if (popup) popup.location = result.authUrl;
          else window.location = result.authUrl;
          pollConnect(result.state, 0, 0);
        }).catch(function (err) {
          try { if (popup) popup.close(); } catch (closeErr) {}
          showError(err);
        });
      }
      // 2026-11-11: a finished connect or reconnect updates the Accounts list in
      // place. The poll and the relay message can both finish it; the first
      // one wins. The account Google just returned is shown at once, then the
      // page reads the full status again (a read right after the write can
      // still show the old status, so it is read again a few times).
      function finishConnect(connectState, result) {
        if (!result || state.connectState !== connectState) return;
        if (result.error) {
          state.connectState = "";
          try { if (window.rsPopup && !window.rsPopup.closed) window.rsPopup.close(); } catch (err) {}
          showError({ message: result.error });
          return;
        }
        if (!result.account) return;
        state.connectState = "";
        try { if (window.rsPopup && !window.rsPopup.closed) window.rsPopup.close(); } catch (err2) {}
        clearError();
        var account = result.account;
        if (state.boot) {
          var list = (state.boot.accounts || []).filter(function (item) { return item && item.accountId !== account.accountId; });
          var prior = (state.boot.accounts || []).filter(function (item) { return item && item.accountId === account.accountId; })[0];
          var shown = {};
          Object.keys(prior || {}).forEach(function (key) { shown[key] = prior[key]; });
          Object.keys(account).forEach(function (key) { shown[key] = account[key]; });
          if (prior && prior.baselined) shown.baselined = true;
          list.push(shown);
          state.boot.accounts = list;
          render();
        }
        refreshAfterConnect(account.accountId, 0);
      }
      var RS_CONNECT_REREAD_MS = [1500, 3000, 6000];
      function refreshAfterConnect(accountId, attempt) {
        call("apiBootstrap").then(function (boot) {
          var row = ((boot && boot.accounts) || []).filter(function (item) { return item && item.accountId === accountId; })[0];
          var stale = !row || row.status !== "ok";
          if (stale && attempt < RS_CONNECT_REREAD_MS.length) {
            setTimeout(function () { refreshAfterConnect(accountId, attempt + 1); }, RS_CONNECT_REREAD_MS[attempt]);
            return;
          }
          applyBoot(boot);
        }).catch(function (err) {
          if (attempt < RS_CONNECT_REREAD_MS.length) setTimeout(function () { refreshAfterConnect(accountId, attempt + 1); }, RS_CONNECT_REREAD_MS[attempt]);
          else showError(err);
        });
      }
      // Polls until the connect finishes, the Google window or not. A failed
      // poll is tried again (up to 5 in a row) instead of ending the wait.
      function pollConnect(connectState, attempt, failures) {
        if (state.connectState !== connectState) return;
        call("apiPollConnect", connectState).then(function (result) {
          if (state.connectState !== connectState) return;
          if (result && result.pending) {
            if (attempt < 200) setTimeout(function () { pollConnect(connectState, attempt + 1, 0); }, 1500);
            return;
          }
          finishConnect(connectState, result);
        }).catch(function (err) {
          if (state.connectState !== connectState) return;
          if ((failures || 0) < 5) setTimeout(function () { pollConnect(connectState, attempt + 1, (failures || 0) + 1); }, 3000);
          else showError(err);
        });
      }
      window.addEventListener("message", function (event) {
        if (event.origin !== "https://rebelsync.com") return;
        var data = event.data || {};
        if (data.type !== "rebelsync-oauth" && data.spike !== "rebelsync-oauth") return;
        if (!data.state || data.state !== state.connectState) return;
        call("apiFinishConnect", data.code || "", data.state || "").then(function (result) {
          finishConnect(data.state, result);
        }).catch(function () {
          // The poll keeps waiting and finishes the connect.
        });
      });
      document.addEventListener("visibilitychange", function () {
        if (pageVisible()) refreshAutoSyncStatus();
        else if (statusTimer) {
          clearTimeout(statusTimer);
          statusTimer = 0;
        }
      });
      window.addEventListener("beforeunload", function (event) {
        if (!state.intervalSaving) return;
        event.preventDefault();
        event.returnValue = "";
      });
      // Left/Right/Home/End move between the visible tabs (tablist pattern).
      var tabList = document.querySelector("nav");
      if (tabList) tabList.addEventListener("keydown", function (event) {
        var keys = { ArrowLeft: -1, ArrowRight: 1, Home: "first", End: "last" };
        if (!(event.key in keys)) return;
        var tabs = Array.prototype.filter.call(tabList.querySelectorAll("button"), function (b) { return !b.hidden; });
        var at = tabs.indexOf(document.activeElement);
        if (at < 0 || !tabs.length) return;
        var step = keys[event.key];
        var next = step === "first" ? 0 : step === "last" ? tabs.length - 1 : (at + step + tabs.length) % tabs.length;
        event.preventDefault();
        tabs[next].focus();
        tabs[next].click();
      });
      document.querySelectorAll("nav button").forEach(function (button) {
        button.addEventListener("click", function () {
          setTab(button.getAttribute("data-tab"));
          clearError();
          render();
        });
      });
      if (window.RS_BOOT) window.RS_BOOT();
      else call("apiBootstrap").then(applyBoot).catch(function (err) {
        state.boot = { accounts: [], configured: false, relayRedirect: "https://rebelsync.com/oauth-relay.html", settings: { region: "US", intervalMinutes: 60, usageStats: true }, regions: ["US"] };
        render();
        showError(err);
      });
