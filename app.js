/* =========================================================
   温泉データベース app.js
   目的：
   1) Supabase が設定されていれば Supabase に保存・読込
   2) Supabase 未設定でも、登録した温泉をこの端末に保存・一覧表示
   3) 保存失敗時も入力内容を失わないようにする
   ========================================================= */

(() => {
  "use strict";

  const TABLE_NAME = "onsen_database";
  const LOCAL_KEY = "onsen_database_local_v1";
  const DRAFT_KEY = "onsen_database_draft_v1";

  function getDraft() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      console.error(error);
      return null;
    }
  }

  function saveDraft(mode, editingIdValue) {
    try {
      const activeTabBtn = document.querySelector("#formTabBar .tab-btn.active");
      const draft = {
        mode,
        editingId: editingIdValue || null,
        data: collectFormData(),
        activeTab: activeTabBtn ? activeTabBtn.dataset.tabTarget : "basic",
        savedAt: new Date().toISOString()
      };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch (error) {
      console.error("下書きの保存に失敗:", error);
    }
  }

  function clearDraft() {
    localStorage.removeItem(DRAFT_KEY);
  }


  // ---------------------------------------------------------
  // Supabase設定
  // config.js があれば window.ONSEN_SUPABASE_CONFIG を使います。
  // まだ設定していない場合は空のままでOKです。
  // ---------------------------------------------------------
  const SUPABASE_URL =
    window.ONSEN_SUPABASE_CONFIG?.url || "";

  const SUPABASE_ANON_KEY =
    window.ONSEN_SUPABASE_CONFIG?.anonKey || "";

  let supabaseClient = null;
  let editingId = null;
  let currentUser = null;
  let myCurrentRating = 0;
  let highlightedFacilityId = null;
  let onsenAreasForMap = [];
  let lastMapItems = [];
  const AREA_CLUSTER_ZOOM_THRESHOLD = 13;
  let myFacilityStatusMap = {};
  let authMode = "login";

  // ログインなしで評価・感想・写真を投稿できるよう、必要になった時点で「匿名ユーザー」を自動で作る
  // （メールアドレスなどは不要。端末のブラウザに紐づく一時アカウントで、投稿の本人確認と1人1票の管理に使う）
  const isRealUser = (u) => !!u && !u.is_anonymous;
  let lastAnonError = "";
  const anonHint = () => (lastAnonError ? `（原因：${lastAnonError}）` : "");
  async function ensureUser() {
    if (!supabaseClient) return null;
    if (currentUser) return currentUser;
    try {
      const { data } = await supabaseClient.auth.getSession();
      if (data?.session?.user) { currentUser = data.session.user; return currentUser; }
      if (typeof supabaseClient.auth.signInAnonymously !== "function") return null;
      const { data: d2, error } = await supabaseClient.auth.signInAnonymously();
      if (error || !d2?.user) { console.warn("anonymous sign-in failed", error); lastAnonError = error ? (error.message || String(error)) : "unknown"; return null; }
      currentUser = d2.user;
      refreshPhotoSection();
      return currentUser;
    } catch (e) { console.warn("ensureUser failed", e); lastAnonError = (e && e.message) || String(e); return null; }
  }
  function updateAuthHeaderUI(user) {
    const btn = $("openAuthButton");
    if (!btn) return;
    if (isRealUser(user)) {
      btn.textContent = "🐥 マイページ";
    } else {
      btn.textContent = "👤 ログイン";
    }
  }

  function updateUserInfoLoginGate() {
    const banner = $("userInfoLoginBanner");
    const content = $("userInfoGatedContent");
    if (currentUser || supabaseClient) {
      banner?.classList.add("hidden");
      content?.classList.remove("locked");
    } else {
      banner?.classList.remove("hidden");
      content?.classList.add("locked");
    }
  }

  async function refreshAuthState() {
    if (!supabaseClient) return null;
    const { data } = await supabaseClient.auth.getSession();
    const user = data?.session?.user || null;
    currentUser = user;
    updateAuthHeaderUI(user);
    updateUserInfoLoginGate();
    loadMyFacilityStatuses();
    refreshPhotoSection();
    return user;
  }

  function setAuthMode(mode) {
    authMode = mode;
    if (mode === "signup") {
      $("authModalTitle").textContent = "新規登録";
      $("authModalDesc").textContent = "メールアドレスとパスワードでアカウントを作成します。";
      $("authSubmit").textContent = "登録する";
      $("authToggleMode").textContent = "ログインはこちら";
      $("authToggleMode").previousSibling.textContent = "すでにアカウントをお持ちの方は";
    } else {
      $("authModalTitle").textContent = "ログイン";
      $("authModalDesc").textContent = "アカウントをお持ちの方はログインしてください。";
      $("authSubmit").textContent = "ログイン";
      $("authToggleMode").textContent = "新規登録はこちら";
      $("authToggleMode").previousSibling.textContent = "アカウントをお持ちでない方は";
    }
    $("authError")?.classList.add("hidden");
  }

  async function openAuthModal() {
    if (!supabaseClient) {
      alert("現在この機能は利用できません（Supabase未設定）。");
      return;
    }
    const user = await refreshAuthState();
    $("authModal")?.classList.remove("hidden");
    $("authModal")?.setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");

    if (isRealUser(user)) {
      $("authLoggedOutView")?.classList.add("hidden");
      $("authLoggedInView")?.classList.remove("hidden");
      $("authModalTitle").textContent = "アカウント";
      $("authModalDesc").textContent = "登録した情報を編集できます。";
      $("authCurrentEmail").textContent = user.email || "";
      setValue("authDisplayName", user.user_metadata?.display_name || "");
    } else {
      $("authLoggedOutView")?.classList.remove("hidden");
      $("authLoggedInView")?.classList.add("hidden");
      setAuthMode("login");
      setValue("authEmail", "");
      setValue("authPassword", "");
    }
  }

  function closeAuthModal() {
    $("authModal")?.classList.add("hidden");
    $("authModal")?.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
  }

  function renderMyRatingStars(rating) {
    const container = $("myRatingStars");
    if (!container) return;
    container.dataset.rating = String(rating || 0);
    container.querySelectorAll(".rating-star").forEach((star) => {
      star.classList.toggle("filled", Number(star.dataset.star) <= rating);
    });
  }

  async function loadMyRatingForOnsen(onsenId) {
    myCurrentRating = 0;
    renderMyRatingStars(0);
    setValue("myImpression", "");
    if (!supabaseClient || !currentUser || !onsenId) return;

    try {
      const { data, error } = await supabaseClient
        .from("ratings")
        .select("rating, impression")
        .eq("onsen_id", onsenId)
        .eq("user_id", currentUser.id)
        .maybeSingle();

      if (error) throw error;
      myCurrentRating = data?.rating || 0;
      renderMyRatingStars(myCurrentRating);
      setValue("myImpression", data?.impression || "");
    } catch (error) {
      console.error("評価の取得に失敗:", error);
    }
  }


  async function loadMyFacilityStatuses() {
    myFacilityStatusMap = {};
    if (!supabaseClient || !currentUser) return;

    try {
      const { data, error } = await supabaseClient
        .from("user_facility_status")
        .select("onsen_id, interested, visited")
        .eq("user_id", currentUser.id);
      if (error) throw error;

      (data || []).forEach((row) => {
        myFacilityStatusMap[row.onsen_id] = { interested: row.interested, visited: row.visited };
      });

      if (window.__onsenData) renderCardsWithData(window.__onsenData);
    } catch (error) {
      console.error("お気に入り状態の取得に失敗:", error);
    }
  }

  async function toggleFacilityFlag(onsenId, flagName) {
    if (!supabaseClient) return;
    if (!currentUser) {
      openAuthModal();
      return;
    }
    if (!onsenId) return;

    const current = myFacilityStatusMap[onsenId] || { interested: false, visited: false };
    const nextValue = !current[flagName];
    const nextStatus = { ...current, [flagName]: nextValue };

    try {
      const { error } = await supabaseClient.from("user_facility_status").upsert(
        {
          user_id: currentUser.id,
          onsen_id: onsenId,
          interested: !!nextStatus.interested,
          visited: !!nextStatus.visited,
          updated_at: new Date().toISOString()
        },
        { onConflict: "user_id,onsen_id" }
      );
      if (error) throw error;

      myFacilityStatusMap[onsenId] = nextStatus;
      if (window.__onsenData) renderCardsWithData(window.__onsenData);
      renderMyPageIfActive();
    } catch (error) {
      alert(`保存できませんでした：${error.message || "不明なエラー"}`);
    }
  }

  async function loadOnsenAreasForMap() {
    if (!supabaseClient) return;
    try {
      const { data, error } = await supabaseClient.from("onsen_areas").select("id, name, facility_ids");
      if (error) throw error;
      onsenAreasForMap = data || [];
      if (window.__onsenData) updateMap(getFilteredSortedList(window.__onsenData));
    } catch (error) {
      console.error("マップ用の温泉地データの取得に失敗:", error);
    }
  }

  async function loadRatingSummary() {
    if (!supabaseClient) return;
    try {
      const { data, error } = await supabaseClient.from("ratings").select("onsen_id, rating");
      if (error) throw error;

      const summary = {};
      (data || []).forEach((row) => {
        if (!summary[row.onsen_id]) summary[row.onsen_id] = { sum: 0, count: 0 };
        summary[row.onsen_id].sum += row.rating;
        summary[row.onsen_id].count += 1;
      });

      window.__ratingSummary = {};
      Object.keys(summary).forEach((id) => {
        window.__ratingSummary[id] = {
          average: summary[id].sum / summary[id].count,
          count: summary[id].count
        };
      });

      if (window.__onsenData) renderCardsWithData(window.__onsenData);
    } catch (error) {
      console.error("評価集計の取得に失敗:", error);
    }
  }

  async function submitMyRating(onsenId, rating) {
    if (!supabaseClient || !currentUser || !onsenId) return;

    try {
      const { error } = await supabaseClient
        .from("ratings")
        .upsert(
          { onsen_id: onsenId, user_id: currentUser.id, rating, updated_at: new Date().toISOString() },
          { onConflict: "onsen_id,user_id" }
        );
      if (error) throw error;
      myCurrentRating = rating;
      renderMyRatingStars(rating);
      loadRatingSummary();
    } catch (error) {
      alert(`評価を送信できませんでした：${error.message || "不明なエラー"}`);
    }
  }

  async function loadOnsenReviews(onsenId) {
    const container = $("onsenReviewsList");
    if (!container) return;
    if (!supabaseClient) {
      container.innerHTML = `<p class="detail-note-tight">まだ感想がありません。</p>`;
      return;
    }

    try {
      const { data, error } = await supabaseClient
        .from("ratings")
        .select("display_name, impression, created_at")
        .eq("onsen_id", onsenId)
        .not("impression", "is", null)
        .neq("impression", "")
        .order("created_at", { ascending: false });

      if (error) throw error;

      if (!data || !data.length) {
        container.innerHTML = `<p class="detail-note-tight">まだ感想がありません。</p>`;
        return;
      }

      container.innerHTML = data
        .map(
          (review, index) => `
            <div class="review-item review-bubble">
              <p class="review-body" id="reviewBody${index}">${escapeHtml(review.impression)}</p>
              <button type="button" class="link-button review-expand" data-target="reviewBody${index}">続きを見る</button>
            </div>
          `
        )
        .join("");

      container.querySelectorAll(".review-expand").forEach((btn) => {
        btn.addEventListener("click", () => {
          const body = $(btn.dataset.target);
          body?.classList.add("review-body-expanded");
          btn.classList.add("hidden");
        });
      });

      // 6行に収まる感想では「続きを見る」を隠す
      container.querySelectorAll(".review-body").forEach((body) => {
        if (body.scrollHeight <= body.clientHeight + 2) {
          const btn = container.querySelector(`[data-target="${body.id}"]`);
          btn?.classList.add("hidden");
        }
      });
    } catch (error) {
      console.error("感想の取得に失敗:", error);
      container.innerHTML = `<p class="detail-note-tight">感想を読み込めませんでした。</p>`;
    }
  }

  async function submitMyImpression(onsenId, impressionText) {
    if (!supabaseClient) return;
    if (!(await ensureUser())) {
      openAuthModal();
      return;
    }
    if (!onsenId) {
      alert("この施設を登録したあとに感想を書けます。");
      return;
    }

    try {
      const displayName = currentUser.user_metadata?.display_name || currentUser.email || "名無しさん";
      const { error } = await supabaseClient.from("ratings").upsert(
        {
          onsen_id: onsenId,
          user_id: currentUser.id,
          impression: impressionText,
          display_name: displayName,
          updated_at: new Date().toISOString()
        },
        { onConflict: "onsen_id,user_id" }
      );
      if (error) throw error;
      alert("感想を保存しました。");
    } catch (error) {
      alert(`感想を保存できませんでした：${error.message || "不明なエラー"}`);
    }
  }


  function initSupabase() {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      return null;
    }

    if (!window.supabase || !window.supabase.createClient) {
      console.warn("Supabaseライブラリが読み込まれていません。");
      return null;
    }

    try {
      return window.supabase.createClient(
        SUPABASE_URL,
        SUPABASE_ANON_KEY
      );
    } catch (error) {
      console.error("Supabase初期化エラー:", error);
      return null;
    }
  }

  supabaseClient = initSupabase();

  // ---------------------------------------------------------
  // 共通
  // ---------------------------------------------------------

  const $ = (id) => document.getElementById(id);

  function value(id) {
    const el = $(id);
    return el ? el.value.trim() : "";
  }

  // マッサージチェアの時間・料金：-1=不明、0=制限なし／無料（同じ列に保存）
  function chairSpecialValue(id) {
    const box = document.querySelector(`.chair-sp-box[data-for="${id}"]:checked`);
    return box ? Number(box.dataset.code) : numberValue(id);
  }
  function setChairSpecial(id, val) {
    const n = val === null || val === undefined || val === "" ? null : Number(val);
    const special = n === -1 || n === 0;
    setValue(id, special ? "" : val);
    document.querySelectorAll(`.chair-sp-box[data-for="${id}"]`).forEach((b) => { b.checked = special && Number(b.dataset.code) === n; });
    syncChairSpecialUI(id);
  }
  function syncChairSpecialUI(id) {
    const on = !!document.querySelector(`.chair-sp-box[data-for="${id}"]:checked`);
    document.querySelector(`.date-wheel-btn[data-number-id="${id}"]`)?.classList.toggle("chair-sp-off", on);
  }
  document.addEventListener("change", (e) => {
    const b = e.target.closest?.(".chair-sp-box");
    if (!b) return;
    const id = b.dataset.for;
    if (b.checked) {
      document.querySelectorAll(`.chair-sp-box[data-for="${id}"]`).forEach((o) => { if (o !== b) o.checked = false; });
      if ($(id)) $(id).value = "";
      refreshWheelFields();
    }
    syncChairSpecialUI(id);
  });
  ["massageChairMinutes", "massageChairPrice"].forEach((id) => {
    $(id)?.addEventListener("input", () => {
      if ($(id).value !== "") {
        document.querySelectorAll(`.chair-sp-box[data-for="${id}"]`).forEach((o) => { o.checked = false; });
        syncChairSpecialUI(id);
      }
    });
  });

  function numberValue(id) {
    const el = $(id);
    if (!el || el.value === "") return null;

    const n = Number(el.value);
    return Number.isFinite(n) ? n : null;
  }

  function checkedValues(name) {
    return [...document.querySelectorAll(`input[name="${name}"]:checked`)]
      .map((el) => el.value);
  }

  function radioValue(name) {
    const el = document.querySelector(`input[name="${name}"]:checked`);
    return el ? el.value : "";
  }

  function checkedBool(id) {
    const el = $(id);
    return !!el?.checked;
  }

  // 時刻は「09:30」の形で保存。終了時間の「翌」にチェックがあれば「翌02:00」の形で保存する
  function timeValue(prefix) {
    const hour = $(`${prefix}Hour`)?.value || "";
    const minute = $(`${prefix}Minute`)?.value || "";
    if (!hour || !minute) return "";
    const next = !!$(`${prefix}Next`)?.checked;
    return `${next ? "翌" : ""}${hour}:${minute}`;
  }

  function dateValue(prefix) {
    const year = $(`${prefix}Year`)?.value || "";
    const month = $(`${prefix}Month`)?.value || "";
    const day = $(`${prefix}Day`)?.value || "";
    if (!year) return "";
    const mm = month ? String(month).padStart(2, "0") : "";
    const dd = day ? String(day).padStart(2, "0") : "";
    return [year, mm, dd].filter(Boolean).join("-");
  }

  function setStatus(message, type = "") {
    const el = $("status");
    if (!el) return;

    el.textContent = message;
    el.className = `status ${type}`.trim();
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  // 表示用：時刻の先頭0を除去（例："06:00" → "6:00"）。<input type="time"> の値設定には使わないこと。
  function ft(v) {
    if (v === null || v === undefined || v === "") return v;
    // 「09:00」→「9:00」、「翌02:00」→「翌2:00」
    return String(v).replace(/^(翌?)0(\d):/, "$1$2:");
  }

  // ---------------------------------------------------------
  // 市区町村・地域の選択肢を都道府県に応じて作る
  // ---------------------------------------------------------

  function populateAreaOptions(prefectureName, selectedValue) {
    const select = $("area");
    if (!select) return;

    const list = window.MUNICIPALITIES_BY_PREFECTURE?.[prefectureName] || [];

    select.innerHTML = "";

    if (!prefectureName) {
      select.innerHTML = '<option value="">先に都道府県を選択してください</option>';
      $("areaOtherWrap")?.classList.add("hidden");
      return;
    }

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "選択してください";
    select.appendChild(placeholder);

    list.forEach((name) => {
      const shortName = name.replace(/^.+郡/, "");
      const opt = document.createElement("option");
      opt.value = shortName;
      opt.textContent = shortName;
      select.appendChild(opt);
    });

    const otherOpt = document.createElement("option");
    otherOpt.value = "その他";
    otherOpt.textContent = "その他（一覧にない場合）";
    select.appendChild(otherOpt);

    // 選択肢の値は「郡」を除いた名前（例：西伯郡南部町 → 南部町）。保存値が郡付きでも一致するようにする
    const shortOf = (s) => String(s).replace(/^.+郡/, "");
    const matched = selectedValue ? list.map(shortOf).find((s) => s === selectedValue || s === shortOf(selectedValue)) : "";
    if (selectedValue && matched) {
      select.value = matched;
      $("areaOtherWrap")?.classList.add("hidden");
    } else if (selectedValue) {
      // 一覧に無い値（旧データ・自由記述など）は「その他」にして元の値を残す
      select.value = "その他";
      $("areaOtherWrap")?.classList.remove("hidden");
      setValue("areaOther", selectedValue);
    } else {
      $("areaOtherWrap")?.classList.add("hidden");
    }
  }

  // ---------------------------------------------------------
  // レンタル品
  // #rentalRows に行を動的に追加・削除できるようにする
  // ---------------------------------------------------------

  let rentalRowSeq = 0;

  function addRentalRow(containerId, name = "", price = "", { focus = true, kind = "" } = {}) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `rental-${++rentalRowSeq}`;
    const row = document.createElement("div");
    row.className = "rental-row";
    row.dataset.rowId = rowId;

    row.innerHTML = `
      <input type="text" class="rental-name" name="rental-name-${rowId}" autocomplete="off" placeholder="例：タオル" maxlength="60" value="${escapeHtml(name)}">
      <input type="number" class="rental-price" name="rental-price-${rowId}" autocomplete="off" placeholder="料金（円）" min="0" value="${escapeHtml(price)}">
      <button type="button" class="remove-rental" aria-label="このレンタル品を削除">×</button>
      <div class="fee-kind" role="group" aria-label="一般・会員"><button type="button" class="fee-kind-btn fk-gen" data-kind="一般" aria-pressed="${kind === "一般"}">一般</button><button type="button" class="fee-kind-btn fk-mem" data-kind="会員" aria-pressed="${kind === "会員"}">会員</button></div>
    `;

    rows.appendChild(row);
    if (focus) {
      row.querySelector(".rental-name")?.focus();
    }
  }

  function bringChip(v) {
    const map = { "持参必須": "b-red", "持参推奨": "b-yellow", "持参不要": "b-blue" };
    return map[v] ? `<span class="usage-chip ${map[v]}">${escapeHtml(v)}</span>` : DETAIL_UNKNOWN_CHIP;
  }

  // 詳細画面（料金タブ）：レンタル品を「左：品名／右：料金」の1行表示にする
  function renderRentalItemsDetail(item) {
    const male = Array.isArray(item.rental_items_male) ? item.rental_items_male : [];
    const female = Array.isArray(item.rental_items_female) ? item.rental_items_female : [];
    if (!male.length && !female.length) return "";
    const rows = (list) => list.map((raw) => {
      const km = /^【(一般|会員)】(.*)$/.exec(String(raw));
      const kind = km ? km[1] : "";
      const text = km ? km[2] : raw;
      const kc = feeKindClass(kind);
      const kb = kind ? `<span class="fkb ${kind === "一般" ? "fkb-gen" : "fkb-mem"}">${kind}</span>` : "";
      const m = String(text).match(/^(.*?)[（(]\s*([\d,，.]+)\s*円\s*[）)]\s*$/);
      return m ? detailRow(`${kb}🧴 ${escapeHtml(m[1] || "レンタル品")}`, `${escapeHtml(m[2])}円`, `rental-d${kc}`)
               : detailRow(`${kb}🧴 ${escapeHtml(String(text))}`, "—", `rental-d${kc}`);
    }).join("");
    const same = JSON.stringify(male) === JSON.stringify(female);
    if (same || !female.length || !male.length) {
      return `<div class="detail-gap"></div>${detailSubhead("🧴 レンタル・購入品")}${rows(male.length ? male : female)}`;
    }
    return `<div class="detail-gap"></div>${detailSubhead("🧴 レンタル・購入品")}<p class="field-subtitle">男性</p>${rows(male)}<p class="field-subtitle">女性</p>${rows(female)}`;
  }

  // レンタル品：基本は男女共通（男性欄の内容を女性にも適用）。切り替えたときだけ男女別
  let rentalSeparate = false;
  function setRentalMode(separate) {
    rentalSeparate = !!separate;
    $("femaleRentalFieldset")?.classList.toggle("shoebox-off", !rentalSeparate);
    const lg = $("maleRentalLegend");
    if (lg) lg.textContent = rentalSeparate ? "🧴 レンタル・購入品（男性）" : "🧴 レンタル・購入品（男女共通）";
    const btn = $("rentalModeBtn");
    if (btn) btn.textContent = rentalSeparate ? "🔗 男女共通に戻す" : "🔀 男女別に入力する";
  }
  function rentalSetsEqual() {
    return JSON.stringify(collectRentalItems("maleRentalRows")) === JSON.stringify(collectRentalItems("femaleRentalRows"));
  }
  function collectRentalItems(containerId) {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];

    rows.querySelectorAll(".rental-row").forEach((row) => {
      const name = row.querySelector(".rental-name")?.value.trim() || "";
      const price = row.querySelector(".rental-price")?.value.trim() || "";

      if (!name && !price) return;

      const kind = row.querySelector(".fee-kind-btn[aria-pressed='true']")?.dataset.kind || "";
      const body = price ? `${name || "レンタル品"}（${price}円）` : name;
      result.push(kind ? `【${kind}】${body}` : body);
    });

    return result;
  }

  // ---------------------------------------------------------
  // 料金（入浴料・その他料金区分）
  // 「区分」「料金」を動的に追加・削除できる汎用の行システム
  // ---------------------------------------------------------

  let feeRowSeq = 0;
  // 「一般」「会員」バッジ（もう一度押すと選択解除）
  document.addEventListener("click", (e) => {
    const btn = e.target.closest?.(".fee-kind-btn");
    if (!btn) return;
    const on = btn.getAttribute("aria-pressed") === "true";
    btn.parentElement.querySelectorAll(".fee-kind-btn").forEach((b) => b.setAttribute("aria-pressed", "false"));
    btn.setAttribute("aria-pressed", on ? "false" : "true");
  });
  const feeKindClass = (k) => (k === "一般" ? " fee-k-gen" : k === "会員" ? " fee-k-mem" : "");
  const feeKindHtml = (cat, k) => `${k === "一般" ? `<span class="fkb fkb-gen">一般</span>` : k === "会員" ? `<span class="fkb fkb-mem">会員</span>` : ""}${escapeHtml(cat)}`;

  function addFeeRow(containerId, category = "", amount = "", { focus = true, kind = "" } = {}) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `fee-${++feeRowSeq}`;
    const row = document.createElement("div");
    row.className = "rental-row";
    row.dataset.rowId = rowId;

    row.innerHTML = `
      <input type="text" class="fee-category" name="fee-category-${rowId}" autocomplete="off" placeholder="区分（例：大人）" maxlength="40" value="${escapeHtml(category)}">
      <input type="number" class="fee-amount" name="fee-amount-${rowId}" autocomplete="off" placeholder="料金（円）" min="0" value="${escapeHtml(amount)}">
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
      <div class="fee-kind" role="group" aria-label="一般・会員"><button type="button" class="fee-kind-btn fk-gen" data-kind="一般" aria-pressed="${kind === "一般"}">一般</button><button type="button" class="fee-kind-btn fk-mem" data-kind="会員" aria-pressed="${kind === "会員"}">会員</button></div>
    `;

    rows.appendChild(row);
    if (focus) {
      row.querySelector(".fee-category")?.focus();
    }
  }

  function addMenuFeeRow(containerId, menu = "", minutes = "", price = "", { focus = true } = {}) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `menu-fee-${++feeRowSeq}`;
    const row = document.createElement("div");
    row.className = "menu-fee-row";
    row.dataset.rowId = rowId;

    row.innerHTML = `
      <input type="text" class="menu-fee-name" name="menu-fee-name-${rowId}" autocomplete="off" placeholder="メニュー（例：もみほぐし）" maxlength="60" value="${escapeHtml(menu)}">
      <input type="number" class="menu-fee-minutes" name="menu-fee-minutes-${rowId}" autocomplete="off" placeholder="分" min="0" value="${escapeHtml(minutes)}">
      <input type="number" class="menu-fee-price" name="menu-fee-price-${rowId}" autocomplete="off" placeholder="円" min="0" value="${escapeHtml(price)}">
      <button type="button" class="remove-rental" aria-label="このメニューを削除">×</button>
    `;

    rows.appendChild(row);
    if (focus) {
      row.querySelector(".menu-fee-name")?.focus();
    }
  }

  function collectMenuFeeRows(containerId) {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];
    rows.querySelectorAll(".menu-fee-row").forEach((row) => {
      const menu = row.querySelector(".menu-fee-name")?.value.trim() || "";
      const minutes = row.querySelector(".menu-fee-minutes")?.value.trim() || "";
      const price = row.querySelector(".menu-fee-price")?.value.trim() || "";

      if (!menu && !minutes && !price) return;

      result.push({
        menu: menu || "メニュー",
        minutes: minutes ? Number(minutes) : null,
        price: price ? Number(price) : null
      });
    });

    return result;
  }

  function populateMenuFeeRows(containerId, items) {
    const rows = $(containerId);
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items) || !items.length) return;

    items.forEach((it) =>
      addMenuFeeRow(containerId, it.menu || "", it.minutes ?? "", it.price ?? "", { focus: false })
    );
  }

  function collectFeeRows(containerId, fallbackCategory = "料金") {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];

    rows.querySelectorAll(".rental-row").forEach((row) => {
      const category = row.querySelector(".fee-category")?.value.trim() || "";
      const amount = row.querySelector(".fee-amount")?.value.trim() || "";

      // 料金が未入力の行は保存しない（区分だけの空行を除外）
      if (!amount) return;

      const kind = row.querySelector(".fee-kind-btn[aria-pressed='true']")?.dataset.kind || "";
      result.push({ category: category || fallbackCategory, amount: Number(amount), ...(kind ? { kind } : {}) });
    });

    return result;
  }

  // メニュー名・時間（分）・料金（円）の3項目版（マッサージ等の料金表用）
  let feeRow3Seq = 0;

  function addFeeRow3(containerId, name = "", minutes = "", price = "", { focus = true } = {}) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `fee3-${++feeRow3Seq}`;
    const row = document.createElement("div");
    row.className = "rental-row rental-row-3";
    row.dataset.rowId = rowId;

    const idM = `fee3m-${rowId}`, idP = `fee3p-${rowId}`;
    NUMBER_WHEELS[idM] = NUMBER_WHEELS.__feeMinutes; NUMBER_WHEELS[idP] = NUMBER_WHEELS.__feePrice;
    row.innerHTML = `
      <input type="text" class="fee3-name" name="fee3-name-${rowId}" autocomplete="off" placeholder="メニュー（例：全身マッサージ）" maxlength="60" value="${escapeHtml(name)}">
      <div class="fee3-wheel"><button type="button" class="date-wheel-btn is-empty" data-number-id="${idM}">分を選択</button><input type="number" id="${idM}" class="fee3-minutes" style="display:none" value="${escapeHtml(minutes)}"></div>
      <div class="fee3-wheel"><button type="button" class="date-wheel-btn is-empty" data-number-id="${idP}">円を選択</button><input type="number" id="${idP}" class="fee3-price" style="display:none" value="${escapeHtml(price)}"></div>
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
    `;

    rows.appendChild(row);
    refreshWheelFields();
    if (focus) {
      row.querySelector(".fee3-name")?.focus();
    }
  }


  // ===== 施設名・電話番号・複数施設（お食事処／売店コーナー／マッサージ／プール／宿泊施設） =====
  const FX_SECTIONS = ["restaurant", "shop", "massage", "pool", "accommodation"];
  function fxAddRow(p, data = {}) {
    const box = $(`${p}ExtraRows`);
    if (!box) return;
    if (box.querySelectorAll(".fx-row").length >= 5) return;
    const row = document.createElement("div");
    row.className = "fx-row";
    row.innerHTML = `
      <input type="text" class="fx-name" maxlength="60" placeholder="施設名" value="${escapeHtml(data.name || "")}">
      <input type="text" class="fx-hours" maxlength="80" placeholder="営業時間（例：11:00〜15:00 水曜定休）" value="${escapeHtml(data.hours || "")}">
      <input type="tel" inputmode="tel" class="fx-phone" maxlength="20" placeholder="電話番号" value="${escapeHtml(data.phone || "")}">
      <button type="button" class="remove-rental fx-remove" aria-label="この施設を削除">×</button>`;
    box.appendChild(row);
  }
  function collectFacilityExtras() {
    const out = {};
    FX_SECTIONS.forEach((p) => {
      out[`${p}_facility_name`] = value(`${p}FacilityName`) || null;
      out[`${p}_phone`] = formatPhoneNumber(value(`${p}Phone`)) || null;
      out[`${p}_extra_facilities`] = [...document.querySelectorAll(`#${p}ExtraRows .fx-row`)].map((r) => ({
        name: r.querySelector(".fx-name").value.trim(),
        hours: r.querySelector(".fx-hours").value.trim(),
        phone: formatPhoneNumber(r.querySelector(".fx-phone").value.trim())
      })).filter((x) => x.name || x.hours || x.phone);
    });
    return out;
  }
  function populateFacilityExtras(item) {
    FX_SECTIONS.forEach((p) => {
      setValue(`${p}FacilityName`, item[`${p}_facility_name`] || "");
      setValue(`${p}Phone`, item[`${p}_phone`] || "");
      const box = $(`${p}ExtraRows`);
      if (box) box.innerHTML = "";
      (Array.isArray(item[`${p}_extra_facilities`]) ? item[`${p}_extra_facilities`] : []).forEach((x) => fxAddRow(p, x));
    });
  }
  document.addEventListener("click", (e) => {
    const add = e.target.closest && e.target.closest(".fx-add");
    if (add) { fxAddRow(add.dataset.fx); return; }
    const rm = e.target.closest && e.target.closest(".fx-remove");
    if (rm) rm.closest(".fx-row")?.remove();
  });
  document.addEventListener("focusout", (e) => {
    const el = e.target;
    if (el && el.classList && el.classList.contains("fx-phone")) { const f = formatPhoneNumber(el.value); if (f !== el.value) el.value = f; }
  });
  function fxPhoneLink(ph) {
    const d = String(ph || "").replace(/[^0-9+]/g, "");
    return d ? `<a href="tel:${escapeHtml(d)}">${escapeHtml(ph)}</a>` : escapeHtml(ph || "");
  }
  function fxNameRow(item, p) { return item[`${p}_facility_name`] ? detailRow("🏷 施設名", escapeHtml(item[`${p}_facility_name`])) : ""; }
  function fxPhoneRow(item, p) {
    let html = item[`${p}_phone`] ? detailRow("📞 電話番号", fxPhoneLink(item[`${p}_phone`])) : "";
    const ex = (Array.isArray(item[`${p}_extra_facilities`]) ? item[`${p}_extra_facilities`] : []).filter((x) => x && (x.name || x.hours || x.phone));
    html += ex.map((x) => `<div class="frame-box fx-box">
        ${x.name ? detailRow("🏷 施設名", escapeHtml(x.name)) : ""}
        ${x.hours ? detailRow("🕒 営業時間", escapeHtml(x.hours)) : ""}
        ${x.phone ? detailRow("📞 電話番号", fxPhoneLink(x.phone)) : ""}
      </div>`).join("");
    return html;
  }

  function collectFeeRows3(containerId) {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];

    rows.querySelectorAll(".rental-row-3").forEach((row) => {
      const name = row.querySelector(".fee3-name")?.value.trim() || "";
      const minutes = row.querySelector(".fee3-minutes")?.value.trim() || "";
      const price = row.querySelector(".fee3-price")?.value.trim() || "";

      if (!name && !minutes && !price) return;

      result.push({
        name: name || "メニュー",
        minutes: minutes ? Number(minutes) : null,
        price: price ? Number(price) : null
      });
    });

    return result;
  }

  // 回数券（区分・枚つづり・円の3項目）
  let ticketRowSeq = 0;

  function addTicketFeeRow(containerId, category = "", sheets = "", price = "", { focus = true, kind = "" } = {}) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `ticket-${++ticketRowSeq}`;
    const row = document.createElement("div");
    row.className = "rental-row rental-row-3";
    row.dataset.rowId = rowId;

    row.innerHTML = `
      <input type="text" class="ticket-category" name="ticket-category-${rowId}" autocomplete="off" placeholder="区分（例：大人）" maxlength="40" value="${escapeHtml(category)}">
      <input type="number" class="ticket-sheets" name="ticket-sheets-${rowId}" autocomplete="off" placeholder="枚つづり" min="0" value="${escapeHtml(sheets)}">
      <input type="number" class="ticket-price" name="ticket-price-${rowId}" autocomplete="off" placeholder="円" min="0" value="${escapeHtml(price)}">
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
      <div class="fee-kind" role="group" aria-label="一般・会員"><button type="button" class="fee-kind-btn fk-gen" data-kind="一般" aria-pressed="${kind === "一般"}">一般</button><button type="button" class="fee-kind-btn fk-mem" data-kind="会員" aria-pressed="${kind === "会員"}">会員</button></div>
    `;

    rows.appendChild(row);
    if (focus) {
      row.querySelector(".ticket-category")?.focus();
    }
  }

  function collectTicketFeeRows(containerId) {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];
    rows.querySelectorAll(".rental-row-3").forEach((row) => {
      const category = row.querySelector(".ticket-category")?.value.trim() || "";
      const sheets = row.querySelector(".ticket-sheets")?.value.trim() || "";
      const price = row.querySelector(".ticket-price")?.value.trim() || "";

      if (!category && !sheets && !price) return;

      const kind = row.querySelector(".fee-kind-btn[aria-pressed='true']")?.dataset.kind || "";
      result.push({
        category: category || "回数券",
        sheets: sheets ? Number(sheets) : null,
        price: price ? Number(price) : null,
        ...(kind ? { kind } : {})
      });
    });

    return result;
  }

  function populateTicketFeeRows(containerId, items) {
    const rows = $(containerId);
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items) || !items.length) return;
    items.forEach((it) =>
      addTicketFeeRow(containerId, it.category || "", it.sheets ?? "", it.price ?? "", { focus: false, kind: it.kind || "" })
    );
  }

  // 会員優待・優待券（対象サービス名・優待内容の2項目）
  let benefitRowSeq = 0;

  // 追加の営業時間帯（開始・終了のペアを複数登録できる）
  let hoursRangeRowSeq = 0;

  function buildHourOptions() {
    let html = '<option value="">--</option>';
    for (let h = 0; h < 24; h++) {
      const v = String(h).padStart(2, "0");
      html += `<option value="${v}">${v}</option>`;
    }
    return html;
  }

  function buildMinuteOptions() {
    let html = '<option value="">--</option>';
    for (let m = 0; m < 60; m += 10) {
      const v = String(m).padStart(2, "0");
      html += `<option value="${v}">${v}</option>`;
    }
    return html;
  }

  const HOURS_ROW_DAY_OPTIONS = ["月", "火", "水", "木", "金", "土", "日", "祝"];
  const sortDays = (days) => (Array.isArray(days) ? [...days].sort((x, y) => HOURS_ROW_DAY_OPTIONS.indexOf(x) - HOURS_ROW_DAY_OPTIONS.indexOf(y)) : days);

  function addHoursRangeRow(
    containerId,
    open = "",
    close = "",
    { focus = true, lastEntry = null, withLastEntry = false, withDays = false, days = [], lastLabel = "最終受付" } = {}
  ) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `hoursrange-${++hoursRangeRowSeq}`;
    const [openH = "", openM = ""] = (open || "").split(":");
    const closeNext = String(close || "").startsWith("翌");
    const [closeH = "", closeM = ""] = String(close || "").replace(/^翌/, "").split(":");
    const lastNext = String(lastEntry || "").startsWith("翌");
    const [lastH = "", lastM = ""] = String(lastEntry || "").replace(/^翌/, "").split(":");
    const hourOptions = buildHourOptions();
    const minuteOptions = buildMinuteOptions();

    const row = document.createElement("div");
    row.className = withLastEntry ? "rental-row hours-range-row with-last-entry" : "rental-row hours-range-row";
    if (withDays) row.classList.add("with-days");
    row.dataset.rowId = rowId;
    row.innerHTML = `
      ${
        withDays
          ? `<div class="hours-row-days checks">${HOURS_ROW_DAY_OPTIONS.map(
              (d) =>
                `<label><input type="checkbox" class="hours-row-day" value="${d}" ${
                  Array.isArray(days) && days.includes(d) ? "checked" : ""
                }>${d}${d === "祝" ? "" : "曜"}</label>`
            ).join("")}</div>`
          : ""
      }
      <div class="hours-time-line">
        <div class="time-select"><select class="hours-open-hour">${hourOptions}</select><span>:</span><select class="hours-open-minute">${minuteOptions}</select></div>
        <span>〜</span>
        <div class="time-select"><select class="hours-close-hour">${hourOptions}</select><span>:</span><select class="hours-close-minute">${minuteOptions}</select><span class="next-day-check"><input type="checkbox" class="hours-close-next" aria-label="翌日（日付をまたぐ）"><span>翌</span></span></div>
        ${
          withLastEntry
            ? `<span class="hours-last-entry-label">${lastLabel}</span><div class="time-select"><select class="hours-last-entry-hour">${hourOptions}</select><span>:</span><select class="hours-last-entry-minute">${minuteOptions}</select><span class="next-day-check"><input type="checkbox" class="hours-last-next" aria-label="翌日（日付をまたぐ）"><span>翌</span></span></div>`
            : ""
        }
        <button type="button" class="remove-rental" aria-label="この時間帯を削除">×</button>
      </div>
    `;
    rows.appendChild(row);

    if (openH) row.querySelector(".hours-open-hour").value = openH;
    if (openM) row.querySelector(".hours-open-minute").value = openM;
    if (closeH) row.querySelector(".hours-close-hour").value = closeH;
    if (closeM) row.querySelector(".hours-close-minute").value = closeM;
    if (closeNext) row.querySelector(".hours-close-next").checked = true;
    if (withLastEntry) {
      if (lastH) row.querySelector(".hours-last-entry-hour").value = lastH;
      if (lastM) row.querySelector(".hours-last-entry-minute").value = lastM;
      if (lastNext) row.querySelector(".hours-last-next").checked = true;
    }

    if (focus) row.querySelector(".hours-open-hour")?.focus();
  }

  function collectHoursRangeRows(containerId, { withLastEntry = false, withDays = false } = {}) {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];
    rows.querySelectorAll(".hours-range-row").forEach((row) => {
      const oh = row.querySelector(".hours-open-hour")?.value || "";
      const om = row.querySelector(".hours-open-minute")?.value || "";
      const ch = row.querySelector(".hours-close-hour")?.value || "";
      const cm = row.querySelector(".hours-close-minute")?.value || "";
      const open = oh && om ? `${oh}:${om}` : "";
      const closeNext = !!row.querySelector(".hours-close-next")?.checked;
      const close = ch && cm ? `${closeNext ? "翌" : ""}${ch}:${cm}` : "";
      let lastEntry = "";
      if (withLastEntry) {
        const lh = row.querySelector(".hours-last-entry-hour")?.value || "";
        const lm = row.querySelector(".hours-last-entry-minute")?.value || "";
        lastEntry = lh && lm ? `${row.querySelector(".hours-last-next")?.checked ? "翌" : ""}${lh}:${lm}` : "";
      }
      let rowDays = [];
      if (withDays) {
        rowDays = Array.from(row.querySelectorAll(".hours-row-day:checked")).map((el) => el.value);
      }
      if (!open && !close && !lastEntry) return;
      const entry = { open, close };
      if (withLastEntry) entry.lastEntry = lastEntry;
      if (withDays) entry.days = rowDays;
      result.push(entry);
    });

    return result;
  }

  function populateHoursRangeRows(containerId, items, { withLastEntry = false, withDays = false, lastLabel = "最終受付" } = {}) {
    const rows = $(containerId);
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items) || !items.length) return;
    items.forEach((it) =>
      addHoursRangeRow(containerId, it.open || "", it.close || "", {
        focus: false,
        lastEntry: it.lastEntry || "",
        withLastEntry,
        withDays,
        lastLabel,
        days: it.days || []
      })
    );
  }

  function addBenefitRow(containerId, service = "", content = "", { focus = true, yen = false } = {}) {
    const rows = $(containerId);
    if (!rows) return;

    const rowId = `benefit-${++benefitRowSeq}`;
    const row = document.createElement("div");
    row.className = "rental-row benefit-row";
    row.dataset.rowId = rowId;

    row.innerHTML = `
      <input type="text" class="benefit-service" name="benefit-service-${rowId}" autocomplete="off" placeholder="対象サービス名" maxlength="60" value="${escapeHtml(service)}">
      <input type="text" class="benefit-content" name="benefit-content-${rowId}" autocomplete="off" placeholder="優待内容" maxlength="100" value="${escapeHtml(content)}">
      <button type="button" class="benefit-yen${yen ? " is-on" : ""}" aria-pressed="${yen ? "true" : "false"}" title="金額表示（右端表記）にする">円</button>
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
    `;

    rows.appendChild(row);
    if (focus) {
      row.querySelector(".benefit-service")?.focus();
    }
  }


  // ===== ポイントカード特典・ボーナスポイントデー =====
  const POINT_REWARD_TYPES = ["円引き", "入浴券", "お食事券", "景品", "その他"];
  let pointRewardSeq = 0;
  function pointRewardLabel(type) {
    return { "円引き": "◯ポイントで◯円引き", "入浴券": "入浴券◯枚", "お食事券": "お食事券", "景品": "景品", "その他": "その他（自由記述）" }[type] || type;
  }
  function syncPointRewardRow(row) {
    const type = row.querySelector(".pt-type")?.value || "円引き";
    const value = row.querySelector(".pt-value");
    const unit = row.querySelector(".pt-unit");
    const num = type === "円引き" || type === "入浴券";
    value.type = num ? "number" : "text";
    if (num) { value.min = "0"; value.inputMode = "numeric"; } else { value.removeAttribute("min"); }
    value.placeholder = type === "円引き" ? "金額" : type === "入浴券" ? "枚数" : type === "その他" ? "内容を入力" : "内容（任意）";
    unit.textContent = type === "円引き" ? "円引き" : type === "入浴券" ? "枚" : "";
    row.querySelector(".pt-line-points span:last-child").textContent = "ポイントで";
  }
  function addPointRewardRow(type = "円引き", points = "", value = "", { focus = true } = {}) {
    const rows = $("pointRewardRows");
    if (!rows) return;
    const row = document.createElement("div");
    row.className = "pt-row pt-reward-row";
    row.dataset.rowId = `ptr-${++pointRewardSeq}`;
    row.innerHTML = `
      <select class="pt-type">${POINT_REWARD_TYPES.map((t) => `<option value="${t}" ${t === type ? "selected" : ""}>${pointRewardLabel(t)}</option>`).join("")}</select>
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
      <div class="pt-line pt-line-points"><input type="number" class="pt-points" min="0" inputmode="numeric" placeholder="ポイント" value="${escapeHtml(String(points ?? ""))}"><span>ポイントで</span></div>
      <div class="pt-line"><input class="pt-value" value="${escapeHtml(String(value ?? ""))}"><span class="pt-unit"></span></div>
    `;
    rows.appendChild(row);
    syncPointRewardRow(row);
    if (focus) row.querySelector(".pt-points")?.focus();
  }
  function collectPointRewards() {
    const result = [];
    $("pointRewardRows")?.querySelectorAll(".pt-reward-row").forEach((row) => {
      const type = row.querySelector(".pt-type")?.value || "円引き";
      const points = row.querySelector(".pt-points")?.value.trim() || "";
      const value = row.querySelector(".pt-value")?.value.trim() || "";
      if (!points && !value) return;
      result.push({ type, points: points === "" ? null : Number(points), value: value });
    });
    return result;
  }
  function populatePointRewards(items) {
    const rows = $("pointRewardRows");
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items)) return;
    items.forEach((it) => addPointRewardRow(it.type || "円引き", it.points ?? "", it.value ?? "", { focus: false }));
  }
  function pointRewardContent(it) {
    const v = it.value != null ? String(it.value) : "";
    if (it.type === "円引き") return v ? `${v}円引き` : "割引";
    if (it.type === "入浴券") return `入浴券${v ? `${v}枚` : ""}`;
    if (it.type === "お食事券") return `お食事券${v ? `（${v}）` : ""}`;
    if (it.type === "景品") return `景品${v ? `（${v}）` : ""}`;
    return v || "その他の特典";
  }
  function pointRewardText(it) {
    const p = it.points != null && it.points !== "" ? `${it.points}ポイントで` : "";
    const v = it.value != null ? String(it.value) : "";
    if (it.type === "円引き") return `${p}${v ? `${v}円引き` : "割引"}`;
    if (it.type === "入浴券") return `${p}入浴券${v ? `${v}枚` : ""}`;
    if (it.type === "お食事券") return `${p}お食事券${v ? `（${v}）` : ""}`;
    if (it.type === "景品") return `${p}景品${v ? `（${v}）` : ""}`;
    return `${p}${v || "その他の特典"}`;
  }
  const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"];
  function syncBonusRow(row) {
    const kind = row.querySelector(".bp-kind")?.value || "monthly";
    row.querySelector(".bp-monthly").classList.toggle("hidden", kind !== "monthly");
    row.querySelector(".bp-weekly").classList.toggle("hidden", kind !== "weekly");
    row.querySelector(".bp-nth").classList.toggle("hidden", kind !== "nth");
  }
  function addBonusPointRow(it = {}, { focus = true } = {}) {
    const rows = $("bonusPointRows");
    if (!rows) return;
    const kind = it.kind || "monthly";
    const wdOpts = (sel) => `<option value="">--</option>${WEEKDAYS_JA.map((w, i) => `<option value="${i}" ${String(sel) === String(i) ? "selected" : ""}>${w}曜日</option>`).join("")}`;
    const row = document.createElement("div");
    row.className = "pt-row pt-bonus-row";
    row.innerHTML = `
      <input type="text" class="bp-name" maxlength="40" placeholder="イベント名" value="${escapeHtml(String(it.name ?? ""))}">
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
      <select class="bp-kind"><option value="monthly" ${kind === "monthly" ? "selected" : ""}>毎月◯日</option><option value="weekly" ${kind === "weekly" ? "selected" : ""}>毎週◯曜日</option><option value="nth" ${kind === "nth" ? "selected" : ""}>毎月第◯◯曜日</option></select>
      <div class="pt-line bp-monthly"><span>毎月</span><select class="bp-day"><option value="">--</option>${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${String(it.day) === String(i + 1) ? "selected" : ""}>${i + 1}</option>`).join("")}</select><span>日</span></div>
      <div class="pt-line bp-weekly"><span>毎週</span><select class="bp-weekday-w">${wdOpts(it.weekday)}</select></div>
      <div class="pt-line bp-nth"><span>毎月第</span><select class="bp-nth-n">${[1, 2, 3, 4, 5, -1].map((n) => `<option value="${n}" ${String(it.nth) === String(n) ? "selected" : ""}>${n === -1 ? "最終" : n}</option>`).join("")}</select><select class="bp-weekday-n">${wdOpts(it.weekday)}</select></div>
      <div class="pt-line"><span>ポイント</span><input type="number" class="bp-mult" min="1" step="0.5" inputmode="decimal" placeholder="倍率" value="${escapeHtml(String(it.multiplier ?? ""))}"><span>倍</span></div>
    `;
    rows.appendChild(row);
    syncBonusRow(row);
    if (focus) row.querySelector(".bp-name")?.focus();
  }
  function collectBonusPoints() {
    const result = [];
    $("bonusPointRows")?.querySelectorAll(".pt-bonus-row").forEach((row) => {
      const name = row.querySelector(".bp-name")?.value.trim() || "";
      const kind = row.querySelector(".bp-kind")?.value || "monthly";
      const mult = row.querySelector(".bp-mult")?.value.trim() || "";
      const day = row.querySelector(".bp-day")?.value || "";
      const weekday = kind === "weekly" ? row.querySelector(".bp-weekday-w")?.value || "" : kind === "nth" ? row.querySelector(".bp-weekday-n")?.value || "" : "";
      const nth = kind === "nth" ? row.querySelector(".bp-nth-n")?.value || "" : "";
      const hasWhen = kind === "monthly" ? day !== "" : weekday !== "";
      if (!name && !hasWhen && !mult) return;
      result.push({
        name, kind,
        day: kind === "monthly" && day !== "" ? Number(day) : null,
        weekday: kind !== "monthly" && weekday !== "" ? Number(weekday) : null,
        nth: kind === "nth" && nth !== "" ? Number(nth) : null,
        multiplier: mult === "" ? null : Number(mult)
      });
    });
    return result;
  }
  function populateBonusPoints(items) {
    const rows = $("bonusPointRows");
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items)) return;
    items.forEach((it) => addBonusPointRow(it, { focus: false }));
  }
  function bonusWhenText(it) {
    const kind = it.kind || "monthly";
    if (kind === "weekly") return it.weekday != null ? `毎週${WEEKDAYS_JA[it.weekday]}曜日` : "";
    if (kind === "nth") return it.weekday != null ? `毎月第${it.nth === -1 ? "最終" : it.nth}${WEEKDAYS_JA[it.weekday]}曜日`.replace("第最終", "最終") : "";
    return it.day != null ? `毎月${it.day}日` : "";
  }
  function bonusPointText(it) {
    const d = bonusWhenText(it);
    const m = it.multiplier != null ? `ポイント${it.multiplier}倍` : "";
    return `✨️ ${it.name ? `${it.name}　` : ""}${[d, m].filter(Boolean).join("は")}`;
  }
  // ===== 会員費（複数選択・種類ごとに料金） =====
  const MEMBERSHIP_FEE_KEYS = { "入会費": "join", "月会費": "monthly", "年会費": "yearly", "買い切り・入会費のみ": "buyout", "その他": "other" };
  function syncMembershipFee(changed) {
    const boxes = [...document.querySelectorAll('input[name="membershipFeeType"]')];
    if (changed && changed.checked) {
      const exclusive = changed.value === "不明" || changed.value === "無料";
      boxes.forEach((b) => {
        if (b === changed) return;
        if (exclusive) b.checked = false;
        else if (b.value === "不明" || b.value === "無料") b.checked = false;
      });
    }
    if (!boxes.some((b) => b.checked)) { const u = boxes.find((b) => b.value === "不明"); if (u) u.checked = true; }
    const on = new Set(boxes.filter((b) => b.checked).map((b) => b.value));
    Object.entries(MEMBERSHIP_FEE_KEYS).forEach(([type, key]) => $(`membershipFeeBox_${key}`)?.classList.toggle("hidden", !on.has(type)));
    $("membershipFeeOther")?.classList.toggle("hidden", !on.has("その他"));
  }
  function collectMembershipFee() {
    const types = checkedValues("membershipFeeType");
    const amounts = {};
    types.forEach((t) => {
      const key = MEMBERSHIP_FEE_KEYS[t];
      if (!key) return;
      const n = numberValue(`membershipFeeAmount_${key}`);
      if (n != null) amounts[t] = n;
    });
    return { types, amounts };
  }
  function restoreMembershipFee(item) {
    let types = Array.isArray(item.membership_fee_types) ? [...item.membership_fee_types] : [];
    const amounts = { ...(item.membership_fee_amounts || {}) };
    if (!types.length && item.membership_fee_type) { // Ver.1.40 の単一選択データの読み替え
      const t = item.membership_fee_type === "買い切り" ? "買い切り・入会費のみ" : item.membership_fee_type;
      types = [t];
      if (item.membership_fee_amount != null) amounts[t] = item.membership_fee_amount;
    }
    document.querySelectorAll('input[name="membershipFeeType"]').forEach((b) => { b.checked = types.includes(b.value); });
    Object.entries(MEMBERSHIP_FEE_KEYS).forEach(([type, key]) => setValue(`membershipFeeAmount_${key}`, amounts[type]));
    syncMembershipFee();
  }
  function membershipFeeText(item) {
    let types = Array.isArray(item.membership_fee_types) ? item.membership_fee_types : [];
    const amounts = item.membership_fee_amounts || {};
    if (!types.length && item.membership_fee_type) {
      const t = item.membership_fee_type === "買い切り" ? "買い切り・入会費のみ" : item.membership_fee_type;
      types = [t];
      if (item.membership_fee_amount != null) amounts[t] = item.membership_fee_amount;
    }
    types = types.filter((t) => t !== "不明");
    if (!types.length) return "";
    return types
      .map((t) => {
        const amt = amounts[t] != null && amounts[t] !== "" ? ` ${Number(amounts[t]).toLocaleString()}円` : "";
        const other = t === "その他" && item.membership_fee_other ? `（${item.membership_fee_other}）` : "";
        return `${t}${other}${amt}`;
      })
      .join("／");
  }

  // ===== ポイント取得条件 =====
  function syncPointEarnRow(row) {
    const type = row.querySelector(".pe-type")?.value || "入浴";
    row.querySelector(".pe-yen-line").classList.toggle("hidden", type !== "金額");
    row.querySelector(".pe-points-line").classList.toggle("hidden", type === "その他");
    row.querySelector(".pe-text-line").classList.toggle("hidden", type !== "その他");
    row.querySelector(".pe-points-pre").textContent = type === "入浴" ? "入浴1回につき" : type === "施設利用" ? "施設利用につき" : "";
  }
  function addPointEarnRow(type = "入浴", points = "", yen = "", text = "", { focus = true } = {}) {
    const rows = $("pointEarnRows");
    if (!rows) return;
    const row = document.createElement("div");
    row.className = "pt-row pt-earn-row";
    row.innerHTML = `
      <select class="pe-type">${[["入浴", "入浴1回につき◯ポイント"], ["施設利用", "施設利用につき◯ポイント"], ["金額", "◯◯円利用につき◯ポイント"], ["その他", "その他の条件"]].map(([v, l]) => `<option value="${v}" ${v === type ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button type="button" class="remove-rental" aria-label="この項目を削除">×</button>
      <div class="pt-line pe-yen-line"><input type="number" class="pe-yen" min="0" inputmode="numeric" placeholder="金額" value="${escapeHtml(String(yen ?? ""))}"><span>円利用につき</span></div>
      <div class="pt-line pe-points-line"><span class="pe-points-pre"></span><input type="number" class="pe-points" min="0" step="any" inputmode="decimal" placeholder="ポイント" value="${escapeHtml(String(points ?? ""))}"><span>ポイント</span></div>
      <div class="pt-line pe-text-line"><input type="text" class="pe-text" maxlength="80" placeholder="条件を入力" value="${escapeHtml(String(text ?? ""))}"></div>
    `;
    rows.appendChild(row);
    syncPointEarnRow(row);
    if (focus) row.querySelector(".pe-points, .pe-text")?.focus();
  }
  function collectPointEarn() {
    const result = [];
    $("pointEarnRows")?.querySelectorAll(".pt-earn-row").forEach((row) => {
      const type = row.querySelector(".pe-type")?.value || "入浴";
      const points = row.querySelector(".pe-points")?.value.trim() || "";
      const yen = row.querySelector(".pe-yen")?.value.trim() || "";
      const text = row.querySelector(".pe-text")?.value.trim() || "";
      if (type === "その他" ? !text : !points) return;
      result.push({ type, points: points === "" ? null : Number(points), yen: type === "金額" && yen !== "" ? Number(yen) : null, text: type === "その他" ? text : "" });
    });
    return result;
  }
  function populatePointEarn(items) {
    const rows = $("pointEarnRows");
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items)) return;
    items.forEach((it) => addPointEarnRow(it.type || "入浴", it.points ?? "", it.yen ?? "", it.text || "", { focus: false }));
  }
  function pointEarnParts(it) {
    if (it.type === "その他") return { left: it.text || "", right: "" };
    const p = it.points != null ? `${it.points}ポイント` : "";
    if (it.type === "金額") return { left: `${it.yen != null ? `${Number(it.yen).toLocaleString()}円` : "◯円"}利用につき`, right: p };
    return { left: it.type === "施設利用" ? "施設利用につき" : "入浴1回につき", right: p };
  }
  const hlRow = (title, lines) => `<div class="hl-row"><p class="pay-sub">${escapeHtml(title)}</p><div class="hl-lines">${lines.map((t) => `<p>${t}</p>`).join("")}</div></div>`;
  const lrRow = (l, r) => `<div class="usage-detail-row detail-info-row rental-d"><span class="dir-label">${escapeHtml(l)}</span><span class="dir-value">${escapeHtml(r)}</span></div>`;
  function pointEarnText(it) {
    if (it.type === "その他") return it.text || "";
    const p = it.points != null ? `${it.points}ポイント` : "";
    if (it.type === "金額") return `${it.yen != null ? `${Number(it.yen).toLocaleString()}円` : "◯円"}利用につき${p}`;
    return `${it.type === "施設利用" ? "施設利用" : "入浴1回"}につき${p}`;
  }
  // ===== 会員特典（① ② … の番号付き） =====
  const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳"];
  const circled = (i) => CIRCLED[i] || `(${i + 1})`;
  function renumberMemberPerks() {
    $("memberPerkRows")?.querySelectorAll(".perk-row").forEach((row, i) => { row.querySelector(".perk-no").textContent = circled(i); });
  }
  function addMemberPerkRow(text = "", { focus = true } = {}) {
    const rows = $("memberPerkRows");
    if (!rows) return;
    if (rows.children.length >= 20) { alert("会員特典は20件まで追加できます。"); return; }
    const row = document.createElement("div");
    row.className = "perk-row";
    row.innerHTML = `<span class="perk-no"></span><textarea class="auto-grow perk-text" rows="1" maxlength="200" placeholder="特典の内容を入力">${escapeHtml(String(text ?? ""))}</textarea><button type="button" class="remove-rental" aria-label="この項目を削除">×</button>`;
    rows.appendChild(row);
    renumberMemberPerks();
    if (focus) row.querySelector("textarea")?.focus();
  }
  function collectMemberPerks() {
    return [...($("memberPerkRows")?.querySelectorAll(".perk-text") || [])].map((t) => t.value.trim()).filter(Boolean);
  }
  function populateMemberPerks(list) {
    const rows = $("memberPerkRows");
    if (!rows) return;
    rows.innerHTML = "";
    if (Array.isArray(list)) list.forEach((t) => addMemberPerkRow(t, { focus: false }));
  }
  // ===== 詳細画面：ポイントカード／会員証（白い枠でひとまとめ） =====
  const MF_PILL = { "不明": "mfp-unknown", "無料": "mfp-free", "入会費": "mfp-join", "月会費": "mfp-month", "年会費": "mfp-year", "買い切り・入会費のみ": "mfp-buyout", "その他": "mfp-other" };
  function payBoxSub(title) { return `<p class="pay-sub">${escapeHtml(title)}</p>`; }
  function renderPointCardBox(item) {
    const v = item.point_card || "不明";
    let body = "";
    if (v === "あり") {
      const earn = Array.isArray(item.point_card_earn) ? item.point_card_earn.map(pointEarnText).filter(Boolean) : [];
      const rewards = Array.isArray(item.point_card_rewards) ? item.point_card_rewards : [];
      const bonus = Array.isArray(item.bonus_point_days) ? item.bonus_point_days : [];
      if (earn.length) body += `<hr class="pay-sep">${hlRow("📍 ポイント取得条件", item.point_card_earn.map(pointEarnParts).filter((p) => p.left || p.right).map((p) => escapeHtml(p.left + p.right)))}`;
      if (rewards.length) {
        body += `<hr class="pay-sep">${payBoxSub("🎁 ポイント特典")}${rewards
          .map((it) => detailRow(escapeHtml(pointRewardContent(it)), it.points != null && it.points !== "" ? `${escapeHtml(String(it.points))}ポイント` : "", "rental-d"))
          .join("")}`;
      }
      body += `<hr class="pay-sep">${payBoxSub("✨️ ボーナスポイントデー")}${bonus.map((it) => `<div class="usage-detail-row detail-info-row lr-free"><span class="dir-label">${escapeHtml(it.name || "ボーナスポイントデー")}</span><span class="dir-value">${escapeHtml(`${bonusWhenText(it)}${it.multiplier != null ? `はポイント${it.multiplier}倍` : ""}`)}</span></div>`).join("")}<p class="pay-line pay-hint">お風呂の日のボーナスポイントは基本情報タブの「📢 イベント情報」をご覧下さい</p>`;
    }
    return `<div class="pay-box"><div class="usage-detail-row"><span>💳 ポイントカード</span>${triChipHtml(v)}</div>${body}</div>`;
  }
  function renderMembershipBox(item) {
    const v = item.membership_card || "不明";
    let body = "";
    if (v === "あり") {
      let types = Array.isArray(item.membership_fee_types) ? item.membership_fee_types : [];
      const amounts = { ...(item.membership_fee_amounts || {}) };
      if (!types.length && item.membership_fee_type) {
        const t = item.membership_fee_type === "買い切り" ? "買い切り・入会費のみ" : item.membership_fee_type;
        types = [t];
        if (item.membership_fee_amount != null) amounts[t] = item.membership_fee_amount;
      }
      types = types.filter((t) => t !== "不明");
      if (types.length) {
        body += `<hr class="pay-sep">${payBoxSub("💴 会員費")}${types
          .map((t) => {
            const amt = amounts[t] != null && amounts[t] !== "" ? `${Number(amounts[t]).toLocaleString()}円` : "";
            const other = t === "その他" && item.membership_fee_other ? `<span class="mfp-note">${escapeHtml(item.membership_fee_other)}</span>` : "";
            return `<div class="usage-detail-row mfp-row"><span class="mfp-left"><span class="mfp ${MF_PILL[t] || "mfp-other"}">${escapeHtml(t)}</span>${other}</span><span class="mfp-amt">${escapeHtml(amt)}</span></div>`;
          })
          .join("")}`;
      }
      const perks = Array.isArray(item.membership_perks) ? item.membership_perks.filter(Boolean) : [];
      if (perks.length) body += `<hr class="pay-sep">${payBoxSub("✨️ 会員特典")}${perks.map((t, i) => `<p class="pay-line pay-perk"><span class="pay-no">${circled(i)}</span><span>${escapeHtml(t)}</span></p>`).join("")}`;
      const url = /^https?:\/\//i.test(String(item.membership_terms_url || "")) ? item.membership_terms_url : "";
      const termsNote = noteBlock(item, "membership_terms_note");
      if (url || termsNote) body += `<hr class="pay-sep">${url ? hlRow("📝 会員規約", [`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">公式サイト等で会員規約を見る ↗</a>`]) : payBoxSub("📝 会員規約")}${termsNote}`;
    }
    return `<div class="pay-box"><div class="usage-detail-row"><span>🪪 会員証</span>${triChipHtml(v)}</div>${body}</div>`;
  }
  function collectBenefitRows(containerId) {
    const rows = $(containerId);
    if (!rows) return [];

    const result = [];
    rows.querySelectorAll(".rental-row").forEach((row) => {
      const service = row.querySelector(".benefit-service")?.value.trim() || "";
      const content = row.querySelector(".benefit-content")?.value.trim() || "";
      if (!service && !content) return;
      const yen = !!row.querySelector(".benefit-yen.is-on");
      result.push(yen ? { service, content, yen: true } : { service, content });
    });

    return result;
  }

  function populateBenefitRows(containerId, items) {
    const rows = $(containerId);
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items) || !items.length) return;
    items.forEach((it) => addBenefitRow(containerId, it.service || "", it.content || "", { focus: false, yen: !!it.yen }));
  }

  const DEFAULT_BATH_FEE_CATEGORIES = [
    "大人",
    "子ども",
    "小学生",
    "幼児",
    "乳幼児",
    "シニア",
    "障がい者",
    "介助者",
    "その他の料金対象"
  ];

  const DEFAULT_OTHER_FEE_CATEGORIES = [
    "貸切風呂",
    "家族風呂",
    "サウナ",
    "岩盤浴",
    "休憩施設",
    "会員料",
    "その他料金区分"
  ];

  // ---------------------------------------------------------
  // フォーム → 保存データ
  // ---------------------------------------------------------

  function collectFormData() {
    if (!shoeboxSeparate) mirrorShoebox(); // 靴箱が男女共通のときは、男性側の内容を女性側へ反映してから集める
    return {
      name: value("name"),
      name_kana: value("nameKana") || null,
      prefecture: value("prefecture"),
      area: value("area") === "その他" ? value("areaOther") : value("area"),
      address: value("address"),
      business_type:
        value("businessType") === "その他" && value("businessTypeOther")
          ? value("businessTypeOther")
          : value("businessType"),
      phone: formatPhoneNumber(value("phone")),
      spring_type:
        radioValue("springType") === "その他" && value("springTypeOther")
          ? value("springTypeOther")
          : radioValue("springType"),
      source_type:
        radioValue("sourceType") === "その他" && value("sourceTypeOther")
          ? value("sourceTypeOther")
          : radioValue("sourceType"),
      nearest_station: value("nearestStation"),
      access_method: value("accessMethod"),

      is_24_hours: checkedBool("is24Hours"),
      open_time: timeValue("openTime"),
      close_time: timeValue("closeTime"),
      pause_start_time: timeValue("pauseStart"),
      pause_end_time: timeValue("pauseEnd"),
      last_entry: timeValue("lastEntry"),
      closed_days: checkedValues("closedDay"),
      overnight_open_time: timeValue("overnightOpen"),
      overnight_close_time: timeValue("overnightClose"),
      overnight_last_entry: timeValue("overnightLastEntry"),
      overnight_days: checkedValues("overnightDays"),
      overnight_additional_hours: collectHoursRangeRows("overnightAdditionalHoursRows", { withLastEntry: true, withDays: true }),
      morning_bath_open_time: timeValue("morningBathOpen"),
      morning_bath_close_time: timeValue("morningBathClose"),
      morning_bath_last_entry: timeValue("morningBathLastEntry"),
      morning_bath_days: checkedValues("morningBathDays"),
      morning_bath_additional_hours: collectHoursRangeRows("morningBathAdditionalHoursRows", { withLastEntry: true, withDays: true }),
      other_hours_label: value("otherHoursLabel"),
      other_hours_open_time: timeValue("otherHoursOpen"),
      other_hours_close_time: timeValue("otherHoursClose"),
      other_hours_last_entry: timeValue("otherHoursLastEntry"),
      other_hours_days: checkedValues("otherHoursDays"),
      other_hours_additional_hours: collectHoursRangeRows("otherHoursAdditionalHoursRows", { withLastEntry: true, withDays: true }),
      closed_nth_weeks: checkedBool("closedNthWeekdayEnabled")
        ? checkedValues("closedNthWeek")
        : null,
      closed_nth_weekday: checkedBool("closedNthWeekdayEnabled") ? value("closedNthWeekday") : null,
      closed_monthly_dates: checkedBool("closedMonthlyDatesEnabled") ? value("closedMonthlyDates") : null,
      closed_irregular: checkedBool("closedIrregular"),
      closed_calendar_based: checkedBool("closedCalendarBased"),
      closed_obon_status: radioValue("closedObonStatus") || "不明",
      closed_obon_short: checkedBool("closedObonShort"),
      closed_obon_start: radioValue("closedObonStatus") === "あり" ? (value("closedObonStart") || null) : null,
      closed_obon_end: radioValue("closedObonStatus") === "あり" ? (value("closedObonEnd") || null) : null,
      closed_newyear_status: radioValue("closedNewyearStatus") || "不明",
      closed_newyear_short: checkedBool("closedNewyearShort"),
      closed_newyear_start: radioValue("closedNewyearStatus") === "あり" ? (value("closedNewyearStart") || null) : null,
      closed_newyear_end: radioValue("closedNewyearStatus") === "あり" ? (value("closedNewyearEnd") || null) : null,
      closed_holiday_rule: radioValue("closedHolidayRule") || null,
      closed_day_pattern_note: value("closedDayPatternNote"),
      closed_days_note: value("closedDaysNote"),
      is_temp_closed: checkedBool("tempClosed"),
      temp_closed_detail: value("tempClosedDetail"),
      is_closed: checkedBool("closedPermanently"),
      weekday_hours_enabled: checkedBool("hasWeekdayHours"),
      overnight_hours_enabled: checkedBool("hasOvernightHours"),
      morning_bath_enabled: checkedBool("hasMorningBath"),
      other_hours_enabled: checkedBool("hasOtherHours"),
      weekday_hours_overrides: (() => {
        const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat", "holiday"];
        const dayChars = { sun: "日", mon: "月", tue: "火", wed: "水", thu: "木", fri: "金", sat: "土", holiday: "祝" };
        const result = {};
        days.forEach((code) => {
          if (!checkedBool(`weekdayHoursEnabled_${code}`)) return;
          const open = timeValue(`weekdayHoursOpen_${code}`);
          const close = timeValue(`weekdayHoursClose_${code}`);
          const lastEntry = timeValue(`weekdayHoursLastEntry_${code}`);
          if (open || close || lastEntry) {
            const nth = code === "holiday" ? [] : checkedValues(`weekdayHoursNth_${code}`).map(Number).filter((n) => Number.isFinite(n));
            result[dayChars[code]] = { open: open || null, close: close || null, lastEntry: lastEntry || null, ...(nth.length ? { nth } : {}) };
          }
        });
        return Object.keys(result).length ? result : null;
      })(),
      hours_note: value("hoursNote"),

      usage: [
        ...checkedValues("usage"),
        ...(checkedBool("usageOtherCheck")
          ? [value("usageOther") || "その他"]
          : [])
      ],

      bath_fees: collectFeeRows("bathFeeRows"),
      ticket_fees: collectTicketFeeRows("ticketFeeRows"),
      disability_fees: collectFeeRows("disabilityFeeRows"),
      private_bath_fees: collectFeeRows("privateBathFeeRows", "家族・貸切風呂"),
      private_bath_duration: numberValue("pbDuration"),
      private_bath_count: (() => { const v = value("pbCount"); if (v === "") return null; return v === "20" ? "20以上" : v; })(),
      private_bath_capacity_status: radioValue("pbCapacityStatus"),
      private_bath_capacity: numberValue("pbCapacity"),
      private_bath_reservation: radioValue("pbReservation"),
      private_bath_cold_bath: radioValue("pbColdBath"),
      private_bath_sauna: radioValue("pbSauna"),
      private_bath_relax_space: radioValue("pbRelax"),
      private_bath_reservation_methods: ["要予約", "当日予約可"].includes(radioValue("pbReservation"))
        ? [...checkedValues("pbReservationMethod"), ...(checkedBool("pbReservationMethodOtherCheck") ? [value("pbReservationMethodOther") || "その他"] : [])]
        : [],
      private_bath_types: collectPbTypes(),
      private_bath_shower_type: [...checkedValues("pbShowerType"), ...(checkedBool("pbShowerTypeOtherCheck") ? [value("pbShowerTypeOther") || "その他"] : [])],
      private_bath_faucet: radioValue("pbFaucet"),
      private_bath_trash: radioValue("pbTrash"),
      private_bath_handrail: radioValue("pbHandrail"),
      private_bath_amenities: PB_AMENITIES.reduce((o, label, i) => { o[label] = radioValue(`pbAmenity${i}`) || "不明"; return o; }, {}),
      private_bath_toilet: radioValue("pbToilet"),
      private_bath_note: value("pbNote"),
      disability_fee_note: value("disabilityFeeNote"),
      member_benefits: collectBenefitRows("memberBenefitRows"),
      special_coupons: collectBenefitRows("specialCouponRows"),
      discount_supplementary_note: value("discountSupplementaryNote"),
      other_fees: collectFeeRows("otherFeeRows"),
      purchase_method: [
        ...checkedValues("purchaseMethod"),
        ...(checkedBool("purchaseMethodOtherCheck")
          ? [value("purchaseMethodOther") || "その他"]
          : [])
      ],
      payment: [
        ...checkedValues("payment"),
        ...(checkedBool("paymentOtherCheck")
          ? [value("paymentOther") || "その他"]
          : [])
      ],
      point_card: radioValue("pointCard"),
      point_card_earn: radioValue("pointCard") === "あり" ? collectPointEarn() : [],
      membership_perks: radioValue("membershipCard") === "あり" ? collectMemberPerks() : [],
      membership_terms_url: radioValue("membershipCard") === "あり" ? value("membershipTermsUrl") || null : null,
      membership_terms_note: radioValue("membershipCard") === "あり" ? value("membershipTermsNote") || null : null,
      point_card_rewards: radioValue("pointCard") === "あり" ? collectPointRewards() : [],
      bonus_point_days: radioValue("pointCard") === "あり" ? collectBonusPoints() : [],
      membership_card: radioValue("membershipCard"),
      membership_fee_types: radioValue("membershipCard") === "あり" ? collectMembershipFee().types : [],
      membership_fee_amounts: radioValue("membershipCard") === "あり" ? collectMembershipFee().amounts : {},
      membership_fee_other: radioValue("membershipCard") === "あり" && checkedValues("membershipFeeType").includes("その他") ? value("membershipFeeOther") || null : null,
      wristband_payment: radioValue("wristbandPayment"),
      money_changer_status: radioValue("moneyChangerStatus"),
      money_changer_place: radioValue("moneyChangerStatus") === "あり"
        ? [
            ...checkedValues("moneyChangerPlace"),
            ...(checkedBool("moneyChangerPlaceOtherCheck") ? [value("moneyChangerPlaceOther") || "その他"] : [])
          ]
        : [],
      price_note: value("priceNote"),

      website: value("website"),
      instagram: value("instagram"),
      twitter: value("twitter"),
      facebook: value("facebook"),

      bath_shape_male: [
        ...checkedValues("maleBathShape"),
        ...(checkedBool("maleBathShapeOtherCheck")
          ? [value("maleBathShapeOther") || "その他の形状"]
          : [])
      ],
      bath_function_male: [
        ...checkedValues("maleBathFunction"),
        ...(checkedBool("maleBathFunctionOtherCheck")
          ? [value("maleBathFunctionOther") || "その他の機能・種類"]
          : [])
      ],
      bath_location_male: radioValue("maleBathLocation") === "その他"
        ? [value("maleBathLocationOther") || "その他"]
        : radioValue("maleBathLocation") ? [radioValue("maleBathLocation")] : [],
      bath_handrail_male: radioValue("maleBathHandrail"),
      toiletry_shelf_male: radioValue("maleToiletryShelf"),
      bath_anteroom_male: radioValue("maleBathAnteroom"),
      bath_drinking_water_male: radioValue("maleBathDrinkingWater"),
      bath_mural_male: radioValue("maleBathMural"),
      bath_mural_type_male: [
        ...checkedValues("maleBathMuralType"),
        ...(checkedBool("maleBathMuralTypeOtherCheck") ? [value("maleBathMuralTypeOther") || "その他"] : [])
      ],
      bath_mural_motif_male: [
        ...checkedValues("maleBathMuralMotif"),
        ...(checkedBool("maleBathMuralMotifOtherCheck") ? [value("maleBathMuralMotifOther") || "その他"] : [])
      ],
      bath_mural_place_male: [
        ...checkedValues("maleBathMuralPlace"),
        ...(checkedBool("maleBathMuralPlaceOtherCheck") ? [value("maleBathMuralPlaceOther") || "その他"] : [])
      ],
      bath_event_male: radioValue("maleBathEvent"),
      bath_event_detail_male: value("maleBathEventDetail"),
      bath_toys_male: radioValue("maleBathToys"),
      bath_toys_detail_male: value("maleBathToysDetail"),
      bath_note_male: value("maleBathNote"),

      bath_shape_female: [
        ...checkedValues("femaleBathShape"),
        ...(checkedBool("femaleBathShapeOtherCheck")
          ? [value("femaleBathShapeOther") || "その他の形状"]
          : [])
      ],
      bath_function_female: [
        ...checkedValues("femaleBathFunction"),
        ...(checkedBool("femaleBathFunctionOtherCheck")
          ? [value("femaleBathFunctionOther") || "その他の機能・種類"]
          : [])
      ],
      bath_location_female: radioValue("femaleBathLocation") === "その他"
        ? [value("femaleBathLocationOther") || "その他"]
        : radioValue("femaleBathLocation") ? [radioValue("femaleBathLocation")] : [],
      bath_handrail_female: radioValue("femaleBathHandrail"),
      toiletry_shelf_female: radioValue("femaleToiletryShelf"),
      bath_anteroom_female: radioValue("femaleBathAnteroom"),
      bath_drinking_water_female: radioValue("femaleBathDrinkingWater"),
      bath_mural_female: radioValue("femaleBathMural"),
      bath_mural_type_female: [
        ...checkedValues("femaleBathMuralType"),
        ...(checkedBool("femaleBathMuralTypeOtherCheck") ? [value("femaleBathMuralTypeOther") || "その他"] : [])
      ],
      bath_mural_motif_female: [
        ...checkedValues("femaleBathMuralMotif"),
        ...(checkedBool("femaleBathMuralMotifOtherCheck") ? [value("femaleBathMuralMotifOther") || "その他"] : [])
      ],
      bath_mural_place_female: [
        ...checkedValues("femaleBathMuralPlace"),
        ...(checkedBool("femaleBathMuralPlaceOtherCheck") ? [value("femaleBathMuralPlaceOther") || "その他"] : [])
      ],
      bath_event_female: radioValue("femaleBathEvent"),
      bath_event_detail_female: value("femaleBathEventDetail"),
      bath_toys_female: radioValue("femaleBathToys"),
      bath_toys_detail_female: value("femaleBathToysDetail"),
      bath_note_female: value("femaleBathNote"),

      // ♨️ 温泉情報
      spring_types: [
        ...checkedValues("springTypes"),
        ...(checkedBool("springTypeOtherCheck")
          ? [value("springTypeOther") || "その他の泉質"]
          : [])
      ],
      indications: [
        ...checkedValues("indications"),
        ...(value("indicationsOther") ? [value("indicationsOther")] : [])
      ],
      source_free_flow: radioValue("sourceFreeFlow"),
      spring_dilution: radioValue("springDilution"),
      spring_heating: radioValue("springHeating"),
      spring_circulation: radioValue("springCirculation"),
      spring_disinfection: radioValue("springDisinfection"),
      spring_usage_note: value("springUsageNote"),
      spring_temperature: numberValue("springTemperature"),
      source_temperature: numberValue("sourceTemperature"),
      spring_ph: numberValue("springPh"),
      spring_ph_nature: checkedValues("springPhNature"),
      spring_osmotic: (checkedValues("springOsmotic")[0] || null),
      spring_source_name: value("springSourceName"),
      spring_open_year: numberValue("springOpenYear"),
      spring_open_year_note: value("springOpenYearNote"),
      spring_analysis: radioValue("springAnalysis"),
      spring_analysis_date: dateValue("springAnalysis"),
      legionella_test: radioValue("legionellaTest"),
      legionella_test_date: dateValue("legionella"),
      legionella_result: radioValue("legionellaResult"),
      spring_info_source: [
        ...checkedValues("springInfoSource"),
        ...(checkedBool("springInfoSourceOtherCheck")
          ? [value("springInfoSourceOther") || "その他"]
          : [])
      ],
      spring_info_check_date: dateValue("springInfoCheck"),
      child_mixed_bathing: radioValue("childMixedBathing"),
      child_age_limit: radioValue("childAgeLimit"),
      child_gender_limit: radioValue("childGenderLimit"),
      child_boy_age_limit: numberValue("childBoyAgeLimit"),
      child_girl_age_limit: numberValue("childGirlAgeLimit"),
      child_boy_grade_limit: numberValue("childBoyGradeLimit"),
      usage_notice: collectUsageNotice(),
      usage_age_limit: numberValue("usageAgeLimit"),
      usage_notice_note: value("usageNoticeNote"),
      child_girl_grade_limit: numberValue("childGirlGradeLimit"),
      child_mixed_bathing_note: value("childMixedBathingNote"),
      child_info_source: [
        ...checkedValues("childInfoSource"),
        ...(checkedBool("childInfoSourceOtherCheck")
          ? [value("childInfoSourceOther") || "その他"]
          : [])
      ],
      child_info_check_date: dateValue("childInfoCheck"),

      // 🧖‍♀️ サウナ関連
      sauna_facility_male: radioValue("maleSaunaFacility"),
      sauna_fee_type_male: radioValue("maleSaunaFeeType"),
      sauna_facility_suspended_male: checkedBool("maleSaunaFacilitySuspended"),
      sauna_facility_location_male:
        radioValue("maleSaunaFacilityLocation") === "その他" && value("maleSaunaFacilityLocationOther")
          ? value("maleSaunaFacilityLocationOther")
          : radioValue("maleSaunaFacilityLocation"),
      sauna_hours_type_male: radioValue("maleSaunaHoursType"),
      sauna_hours_weekday_open_male: timeValue("maleSaunaHoursWeekdayOpen"),
      sauna_hours_weekday_close_male: timeValue("maleSaunaHoursWeekdayClose"),
      sauna_hours_saturday_open_male: timeValue("maleSaunaHoursSaturdayOpen"),
      sauna_hours_saturday_close_male: timeValue("maleSaunaHoursSaturdayClose"),
      sauna_hours_sunday_open_male: timeValue("maleSaunaHoursSundayOpen"),
      sauna_hours_sunday_close_male: timeValue("maleSaunaHoursSundayClose"),
      sauna_hours_holiday_open_male: timeValue("maleSaunaHoursHolidayOpen"),
      sauna_hours_holiday_close_male: timeValue("maleSaunaHoursHolidayClose"),
      sauna_pause_start_male: timeValue("maleSaunaPauseStart"),
      sauna_pause_end_male: timeValue("maleSaunaPauseEnd"),
      sauna_types_male: [
        ...checkedValues("maleSaunaTypes"),
        ...(checkedBool("maleSaunaTypesOtherCheck")
          ? [value("maleSaunaTypesOther") || "その他"]
          : [])
      ],
      sauna_temp_min_male: numberValue("maleSaunaTempMin"),
      sauna_temp_max_male: numberValue("maleSaunaTempMax"),
      sauna_humidity_min_male: numberValue("maleSaunaHumidityMin"),
      sauna_humidity_max_male: numberValue("maleSaunaHumidityMax"),
      sauna_capacity_number_male: numberValue("maleSaunaCapacityNumber"),
      sauna_capacity_range_male: value("maleSaunaCapacityRange"),
      sauna_thermometer_male: radioValue("maleSaunaThermometer"),
      sauna_clock_male: radioValue("maleSaunaClock"),
      sauna_twelve_min_timer_male: radioValue("maleSaunaTwelveMinTimer"),
      sauna_hourglass_male: radioValue("maleSaunaHourglass"),
      sauna_tv_male: radioValue("maleSaunaTv"),
      sauna_tv_remote_male: radioValue("maleSaunaTvRemote"),
      sauna_emergency_button_male: radioValue("maleSaunaEmergencyButton"),
      sauna_sweat_towel_male: radioValue("maleSaunaSweatTowel"),
      sauna_mat_bring_male: radioValue("maleSaunaMatBring"),
      sauna_stones_male: radioValue("maleSaunaStones"),
      sauna_stove_type_male: [...checkedValues("maleSaunaStoveTypeSel"), ...(checkedBool("maleSaunaStoveTypeOtherCheck") ? [value("maleSaunaStoveTypeOther") || "その他"] : [])].join("、") || null,
      sauna_stove_count_status_male: radioValue("maleSaunaStoveCountStatus"),
      sauna_stove_count_male: numberValue("maleSaunaStoveCount"),
      sauna_stove_brand_male: value("maleSaunaStoveBrand"),
      sauna_mat_rental_male: radioValue("maleSaunaMatRental"),
      sauna_mat_type_male: [
        ...checkedValues("maleSaunaMatType"),
        ...(checkedBool("maleSaunaMatTypeOtherCheck")
          ? [value("maleSaunaMatTypeOther") || "その他"]
          : [])
      ],
      sauna_mat_usage_male: [
        ...checkedValues("maleSaunaMatUsage"),
        ...(checkedBool("maleSaunaMatUsageOtherCheck")
          ? [value("maleSaunaMatUsageOther") || "その他"]
          : [])
      ],
      sauna_mat_placement_male: [
        ...checkedValues("maleSaunaMatPlacement"),
        ...(checkedBool("maleSaunaMatPlacementOtherCheck")
          ? [value("maleSaunaMatPlacementOther") || "その他"]
          : [])
      ],
      sauna_goods_rental_male: radioValue("maleSaunaGoodsRental"),
      sauna_goods_sale_male: radioValue("maleSaunaGoodsSale"),
      sauna_loyly_male: radioValue("maleSaunaLoyly"),
      sauna_whisking_male: radioValue("maleSaunaWhisking"),
      sauna_loyly_type_male: [
        ...checkedValues("maleSaunaLoylyType"),
        ...(checkedBool("maleSaunaLoylyTypeOtherCheck")
          ? [value("maleSaunaLoylyTypeOther") || "その他"]
          : [])
      ],
      sauna_aroma_loyly_male: radioValue("maleSaunaAromaLoyly"),
      sauna_aroma_type_male: [...checkedValues("maleSaunaAromaTypeSel"), ...(checkedBool("maleSaunaAromaTypeOtherCheck") ? [value("maleSaunaAromaTypeOther") || "その他"] : [])].join("、") || null,
      sauna_aufguss_male: radioValue("maleSaunaAufguss"),
      sauna_loyly_frequency_male: radioValue("maleSaunaLoylyFrequency"),
      sauna_loyly_interval_minutes_male: numberValue("maleSaunaLoylyIntervalMinutes"),
      sauna_loyly_interval_note_male: value("maleSaunaLoylyIntervalNote"),
      sauna_loyly_reservation_male: radioValue("maleSaunaLoylyReservation"),
      sauna_loyly_note_male: value("maleSaunaLoylyNote"),
      sauna_door_type_male:
        radioValue("maleSaunaDoorType") === "その他" && value("maleSaunaDoorTypeOther")
          ? value("maleSaunaDoorTypeOther")
          : radioValue("maleSaunaDoorType"),
      sauna_exit_direction_male: radioValue("maleSaunaExitDirection"),
      sauna_light_brightness_male: radioValue("maleSaunaLightBrightness"),
      sauna_room_note_male: value("maleSaunaRoomNote"),

      cold_bath_availability_male: radioValue("maleColdBathAvailability"),
      cold_bath_count_male: numberValue("maleColdBathCount"),
      cold_bath_shape_male: checkedValues("maleColdBathShape"),
      cold_bath_location_male: radioValue("maleColdBathLocation") ? [radioValue("maleColdBathLocation")] : [],
      cold_bath_source_male: [
        ...checkedValues("maleColdBathSource"),
        ...(checkedBool("maleColdBathSourceOtherCheck")
          ? [value("maleColdBathSourceOther") || "その他"]
          : [])
      ],
      cold_bath_cooling_male: [
        ...checkedValues("maleColdBathCooling"),
        ...(checkedBool("maleColdBathCoolingOtherCheck")
          ? [value("maleColdBathCoolingOther") || "その他"]
          : [])
      ],
      cold_bath_flow_male: [
        ...checkedValues("maleColdBathFlow"),
        ...(checkedBool("maleColdBathFlowOtherCheck")
          ? [value("maleColdBathFlowOther") || "その他"]
          : [])
      ],
      cold_bath_temp_min_male: numberValue("maleColdBathTempMin"),
      cold_bath_temp_max_male: numberValue("maleColdBathTempMax"),
      cold_bath_capacity_male: numberValue("maleColdBathCapacity"),
      cold_bath_depth_male: numberValue("maleColdBathDepth"),
      cold_shower_male: radioValue("maleColdShower"),
      cold_bath_falling_water_male: radioValue("maleColdFallingWater"),
      cold_bath_note_male: value("maleColdBathNote"),

      tonoi_space_male: radioValue("maleTonoiSpace"),
      outdoor_male: radioValue("maleOutdoor"),
      outdoor_location_male: [
        ...checkedValues("maleOutdoorLocation"),
        ...(checkedBool("maleOutdoorLocationOtherCheck")
          ? [value("maleOutdoorLocationOther") || "その他"]
          : [])
      ],
      indoor_bathing_male: radioValue("maleIndoorBathing"),
      indoor_location_male: [
        ...checkedValues("maleIndoorLocation"),
        ...(checkedBool("maleIndoorLocationOtherCheck")
          ? [value("maleIndoorLocationOther") || "その他"]
          : [])
      ],
      tori_toi_chair_male: radioValue("maleToriToiChair"),
      tori_toi_chair_count_male: numberValue("maleToriToiChairCount"),
      recline_chair_male: radioValue("maleReclineChair"),
      recline_chair_count_male: numberValue("maleReclineChairCount"),
      infinity_chair_male: radioValue("maleInfinityChair"),
      infinity_chair_count_male: numberValue("maleInfinityChairCount"),
      bench_male: radioValue("maleBench"),
      bench_count_male: numberValue("maleBenchCount"),
      deck_chair_male: radioValue("maleDeckChair"),
      deck_chair_count_male: numberValue("maleDeckChairCount"),
      laying_space_male: radioValue("maleLayingSpace"),
      laying_space_material_male: [
        ...checkedValues("maleLayingSpaceMaterial"),
        ...(checkedBool("maleLayingSpaceMaterialOtherCheck")
          ? [value("maleLayingSpaceMaterialOther") || "その他"]
          : [])
      ],
      tori_toi_other_note_male: value("maleToriToiOtherNote"),
      roof_rain_protection_male: radioValue("maleRoofRainProtection"),
      sun_shade_male: radioValue("maleSunShade"),
      scenery_male: [
        ...checkedValues("maleScenery"),
        ...(checkedBool("maleSceneryOtherCheck")
          ? [value("maleSceneryOther") || "その他"]
          : [])
      ],
      outdoor_indoor_note_male: value("maleOutdoorIndoorNote"),

      // 🧖‍♀️ サウナ関連
      sauna_facility_female: radioValue("femaleSaunaFacility"),
      sauna_fee_type_female: radioValue("femaleSaunaFeeType"),
      sauna_facility_suspended_female: checkedBool("femaleSaunaFacilitySuspended"),
      sauna_facility_location_female:
        radioValue("femaleSaunaFacilityLocation") === "その他" && value("femaleSaunaFacilityLocationOther")
          ? value("femaleSaunaFacilityLocationOther")
          : radioValue("femaleSaunaFacilityLocation"),
      sauna_hours_type_female: radioValue("femaleSaunaHoursType"),
      sauna_hours_weekday_open_female: timeValue("femaleSaunaHoursWeekdayOpen"),
      sauna_hours_weekday_close_female: timeValue("femaleSaunaHoursWeekdayClose"),
      sauna_hours_saturday_open_female: timeValue("femaleSaunaHoursSaturdayOpen"),
      sauna_hours_saturday_close_female: timeValue("femaleSaunaHoursSaturdayClose"),
      sauna_hours_sunday_open_female: timeValue("femaleSaunaHoursSundayOpen"),
      sauna_hours_sunday_close_female: timeValue("femaleSaunaHoursSundayClose"),
      sauna_hours_holiday_open_female: timeValue("femaleSaunaHoursHolidayOpen"),
      sauna_hours_holiday_close_female: timeValue("femaleSaunaHoursHolidayClose"),
      sauna_pause_start_female: timeValue("femaleSaunaPauseStart"),
      sauna_pause_end_female: timeValue("femaleSaunaPauseEnd"),
      sauna_types_female: [
        ...checkedValues("femaleSaunaTypes"),
        ...(checkedBool("femaleSaunaTypesOtherCheck")
          ? [value("femaleSaunaTypesOther") || "その他"]
          : [])
      ],
      sauna_temp_min_female: numberValue("femaleSaunaTempMin"),
      sauna_temp_max_female: numberValue("femaleSaunaTempMax"),
      sauna_humidity_min_female: numberValue("femaleSaunaHumidityMin"),
      sauna_humidity_max_female: numberValue("femaleSaunaHumidityMax"),
      sauna_capacity_number_female: numberValue("femaleSaunaCapacityNumber"),
      sauna_capacity_range_female: value("femaleSaunaCapacityRange"),
      sauna_thermometer_female: radioValue("femaleSaunaThermometer"),
      sauna_clock_female: radioValue("femaleSaunaClock"),
      sauna_twelve_min_timer_female: radioValue("femaleSaunaTwelveMinTimer"),
      sauna_hourglass_female: radioValue("femaleSaunaHourglass"),
      sauna_tv_female: radioValue("femaleSaunaTv"),
      sauna_tv_remote_female: radioValue("femaleSaunaTvRemote"),
      sauna_emergency_button_female: radioValue("femaleSaunaEmergencyButton"),
      sauna_sweat_towel_female: radioValue("femaleSaunaSweatTowel"),
      sauna_mat_bring_female: radioValue("femaleSaunaMatBring"),
      sauna_stones_female: radioValue("femaleSaunaStones"),
      sauna_stove_type_female: [...checkedValues("femaleSaunaStoveTypeSel"), ...(checkedBool("femaleSaunaStoveTypeOtherCheck") ? [value("femaleSaunaStoveTypeOther") || "その他"] : [])].join("、") || null,
      sauna_stove_count_status_female: radioValue("femaleSaunaStoveCountStatus"),
      sauna_stove_count_female: numberValue("femaleSaunaStoveCount"),
      sauna_stove_brand_female: value("femaleSaunaStoveBrand"),
      sauna_mat_rental_female: radioValue("femaleSaunaMatRental"),
      sauna_mat_type_female: [
        ...checkedValues("femaleSaunaMatType"),
        ...(checkedBool("femaleSaunaMatTypeOtherCheck")
          ? [value("femaleSaunaMatTypeOther") || "その他"]
          : [])
      ],
      sauna_mat_usage_female: [
        ...checkedValues("femaleSaunaMatUsage"),
        ...(checkedBool("femaleSaunaMatUsageOtherCheck")
          ? [value("femaleSaunaMatUsageOther") || "その他"]
          : [])
      ],
      sauna_mat_placement_female: [
        ...checkedValues("femaleSaunaMatPlacement"),
        ...(checkedBool("femaleSaunaMatPlacementOtherCheck")
          ? [value("femaleSaunaMatPlacementOther") || "その他"]
          : [])
      ],
      sauna_goods_rental_female: radioValue("femaleSaunaGoodsRental"),
      sauna_goods_sale_female: radioValue("femaleSaunaGoodsSale"),
      sauna_loyly_female: radioValue("femaleSaunaLoyly"),
      sauna_whisking_female: radioValue("femaleSaunaWhisking"),
      sauna_loyly_type_female: [
        ...checkedValues("femaleSaunaLoylyType"),
        ...(checkedBool("femaleSaunaLoylyTypeOtherCheck")
          ? [value("femaleSaunaLoylyTypeOther") || "その他"]
          : [])
      ],
      sauna_aroma_loyly_female: radioValue("femaleSaunaAromaLoyly"),
      sauna_aroma_type_female: [...checkedValues("femaleSaunaAromaTypeSel"), ...(checkedBool("femaleSaunaAromaTypeOtherCheck") ? [value("femaleSaunaAromaTypeOther") || "その他"] : [])].join("、") || null,
      sauna_aufguss_female: radioValue("femaleSaunaAufguss"),
      sauna_loyly_frequency_female: radioValue("femaleSaunaLoylyFrequency"),
      sauna_loyly_interval_minutes_female: numberValue("femaleSaunaLoylyIntervalMinutes"),
      sauna_loyly_interval_note_female: value("femaleSaunaLoylyIntervalNote"),
      sauna_loyly_reservation_female: radioValue("femaleSaunaLoylyReservation"),
      sauna_loyly_note_female: value("femaleSaunaLoylyNote"),
      sauna_door_type_female:
        radioValue("femaleSaunaDoorType") === "その他" && value("femaleSaunaDoorTypeOther")
          ? value("femaleSaunaDoorTypeOther")
          : radioValue("femaleSaunaDoorType"),
      sauna_exit_direction_female: radioValue("femaleSaunaExitDirection"),
      sauna_light_brightness_female: radioValue("femaleSaunaLightBrightness"),
      sauna_room_note_female: value("femaleSaunaRoomNote"),

      cold_bath_availability_female: radioValue("femaleColdBathAvailability"),
      cold_bath_count_female: numberValue("femaleColdBathCount"),
      cold_bath_shape_female: checkedValues("femaleColdBathShape"),
      cold_bath_location_female: radioValue("femaleColdBathLocation") ? [radioValue("femaleColdBathLocation")] : [],
      cold_bath_source_female: [
        ...checkedValues("femaleColdBathSource"),
        ...(checkedBool("femaleColdBathSourceOtherCheck")
          ? [value("femaleColdBathSourceOther") || "その他"]
          : [])
      ],
      cold_bath_cooling_female: [
        ...checkedValues("femaleColdBathCooling"),
        ...(checkedBool("femaleColdBathCoolingOtherCheck")
          ? [value("femaleColdBathCoolingOther") || "その他"]
          : [])
      ],
      cold_bath_flow_female: [
        ...checkedValues("femaleColdBathFlow"),
        ...(checkedBool("femaleColdBathFlowOtherCheck")
          ? [value("femaleColdBathFlowOther") || "その他"]
          : [])
      ],
      cold_bath_temp_min_female: numberValue("femaleColdBathTempMin"),
      cold_bath_temp_max_female: numberValue("femaleColdBathTempMax"),
      cold_bath_capacity_female: numberValue("femaleColdBathCapacity"),
      cold_bath_depth_female: numberValue("femaleColdBathDepth"),
      cold_shower_female: radioValue("femaleColdShower"),
      cold_bath_falling_water_female: radioValue("femaleColdFallingWater"),
      cold_bath_note_female: value("femaleColdBathNote"),

      tonoi_space_female: radioValue("femaleTonoiSpace"),
      outdoor_female: radioValue("femaleOutdoor"),
      outdoor_location_female: [
        ...checkedValues("femaleOutdoorLocation"),
        ...(checkedBool("femaleOutdoorLocationOtherCheck")
          ? [value("femaleOutdoorLocationOther") || "その他"]
          : [])
      ],
      indoor_bathing_female: radioValue("femaleIndoorBathing"),
      indoor_location_female: [
        ...checkedValues("femaleIndoorLocation"),
        ...(checkedBool("femaleIndoorLocationOtherCheck")
          ? [value("femaleIndoorLocationOther") || "その他"]
          : [])
      ],
      tori_toi_chair_female: radioValue("femaleToriToiChair"),
      tori_toi_chair_count_female: numberValue("femaleToriToiChairCount"),
      recline_chair_female: radioValue("femaleReclineChair"),
      recline_chair_count_female: numberValue("femaleReclineChairCount"),
      infinity_chair_female: radioValue("femaleInfinityChair"),
      infinity_chair_count_female: numberValue("femaleInfinityChairCount"),
      bench_female: radioValue("femaleBench"),
      bench_count_female: numberValue("femaleBenchCount"),
      deck_chair_female: radioValue("femaleDeckChair"),
      deck_chair_count_female: numberValue("femaleDeckChairCount"),
      laying_space_female: radioValue("femaleLayingSpace"),
      laying_space_material_female: [
        ...checkedValues("femaleLayingSpaceMaterial"),
        ...(checkedBool("femaleLayingSpaceMaterialOtherCheck")
          ? [value("femaleLayingSpaceMaterialOther") || "その他"]
          : [])
      ],
      tori_toi_other_note_female: value("femaleToriToiOtherNote"),
      roof_rain_protection_female: radioValue("femaleRoofRainProtection"),
      sun_shade_female: radioValue("femaleSunShade"),
      scenery_female: [
        ...checkedValues("femaleScenery"),
        ...(checkedBool("femaleSceneryOtherCheck")
          ? [value("femaleSceneryOther") || "その他"]
          : [])
      ],
      outdoor_indoor_note_female: value("femaleOutdoorIndoorNote"),

      // 🚿 シャワー
      shower_count_male: value("maleShowerCount"),
      shower_type_male: [
        ...checkedValues("maleShowerType"),
        ...(checkedBool("maleShowerTypeOtherCheck")
          ? [value("maleShowerTypeOther") || "その他"]
          : [])
      ],
      shower_head_info_male: value("maleShowerHeadInfo"),
      shower_faucet_male: radioValue("maleShowerFaucet"),
      shower_booth_male: radioValue("maleShowerBooth"),
      wash_area_divider_male: radioValue("maleWashAreaDivider"),
      bath_trash_bin_male: radioValue("maleBathTrashBin"),
      pre_rinse_water_male: radioValue("malePreRinseWater"),
      shower_note_male: value("maleShowerNote"),

      // 🧴 アメニティ・備品
      shampoo_conditioner_male: radioValue("maleShampooConditioner"),
      body_soap_male: radioValue("maleBodySoap"),
      soap_male: radioValue("maleSoap"),
      face_wash_male: radioValue("maleFaceWash"),
      cleansing_male: radioValue("maleCleansing"),
      basin_male: radioValue("maleBasin"),
      bath_chair_male: radioValue("maleBathChair"),
      shower_chair_male: radioValue("maleShowerChair"),
      rental_items_male: collectRentalItems("maleRentalRows"),
      dryer_status_male: radioValue("maleDryerStatus"),
      dryer_count_male: value("maleDryerCount") === "15" ? "15以上" : value("maleDryerCount"),
      dryer_fee_male: radioValue("maleDryerFee"),
      dryer_fee_seconds_male: radioValue("maleDryerFee") === "有料" ? numberValue("maleDryerFeeSec") : null,
      dryer_fee_yen_male: radioValue("maleDryerFee") === "有料" ? numberValue("maleDryerFeeYen") : null,
      dryer_brand_male: value("maleDryerBrand"),
      dryer_bring_own_male: radioValue("maleDryerBringOwn"),
      tissue_male: radioValue("maleTissue"),
      cotton_swab_male: radioValue("maleCottonSwab"),
      cosmetics_male: radioValue("maleCosmetics"),
      comb_brush_male: radioValue("maleCombBrush"),
      hair_tie_male: radioValue("maleHairTie"),
      powder_room_male: radioValue("malePowderRoom"),
      vanity_male: radioValue("maleVanity"),
      water_cooler_male: radioValue("maleWaterCooler"),
      fan_male: radioValue("maleFan"),
      scale_male: radioValue("maleScale"),
      blood_pressure_monitor_male: radioValue("maleBloodPressureMonitor"),
      trash_bin_male: radioValue("maleTrashBin"),
      locker_room_chair_male: radioValue("maleLockerRoomChair"),
      baby_chair_male: radioValue("maleBabyChair"),
      baby_bed_male: radioValue("maleBabyBed"),
      amenity_note_male: value("maleAmenityNote"),

      // 🚿 シャワー
      shower_count_female: value("femaleShowerCount"),
      shower_type_female: [
        ...checkedValues("femaleShowerType"),
        ...(checkedBool("femaleShowerTypeOtherCheck")
          ? [value("femaleShowerTypeOther") || "その他"]
          : [])
      ],
      shower_head_info_female: value("femaleShowerHeadInfo"),
      shower_faucet_female: radioValue("femaleShowerFaucet"),
      shower_booth_female: radioValue("femaleShowerBooth"),
      wash_area_divider_female: radioValue("femaleWashAreaDivider"),
      bath_trash_bin_female: radioValue("femaleBathTrashBin"),
      pre_rinse_water_female: radioValue("femalePreRinseWater"),
      shower_note_female: value("femaleShowerNote"),

      // 🧴 アメニティ・備品
      shampoo_conditioner_female: radioValue("femaleShampooConditioner"),
      body_soap_female: radioValue("femaleBodySoap"),
      soap_female: radioValue("femaleSoap"),
      face_wash_female: radioValue("femaleFaceWash"),
      cleansing_female: radioValue("femaleCleansing"),
      basin_female: radioValue("femaleBasin"),
      bath_chair_female: radioValue("femaleBathChair"),
      shower_chair_female: radioValue("femaleShowerChair"),
      rental_items_female: collectRentalItems(rentalSeparate ? "femaleRentalRows" : "maleRentalRows"),
      dryer_status_female: radioValue("femaleDryerStatus"),
      dryer_count_female: value("femaleDryerCount") === "15" ? "15以上" : value("femaleDryerCount"),
      dryer_fee_female: radioValue("femaleDryerFee"),
      dryer_fee_seconds_female: radioValue("femaleDryerFee") === "有料" ? numberValue("femaleDryerFeeSec") : null,
      dryer_fee_yen_female: radioValue("femaleDryerFee") === "有料" ? numberValue("femaleDryerFeeYen") : null,
      dryer_brand_female: value("femaleDryerBrand"),
      dryer_bring_own_female: radioValue("femaleDryerBringOwn"),
      tissue_female: radioValue("femaleTissue"),
      cotton_swab_female: radioValue("femaleCottonSwab"),
      cosmetics_female: radioValue("femaleCosmetics"),
      comb_brush_female: radioValue("femaleCombBrush"),
      hair_tie_female: radioValue("femaleHairTie"),
      powder_room_female: radioValue("femalePowderRoom"),
      vanity_female: radioValue("femaleVanity"),
      water_cooler_female: radioValue("femaleWaterCooler"),
      fan_female: radioValue("femaleFan"),
      scale_female: radioValue("femaleScale"),
      blood_pressure_monitor_female: radioValue("femaleBloodPressureMonitor"),
      trash_bin_female: radioValue("femaleTrashBin"),
      locker_room_chair_female: radioValue("femaleLockerRoomChair"),
      baby_chair_female: radioValue("femaleBabyChair"),
      baby_bed_female: radioValue("femaleBabyBed"),
      amenity_note_female: value("femaleAmenityNote"),

      // 🔐 ロッカー
      locker_count_male: value("maleLockerCount"),
      locker_key_type_male: [
        ...checkedValues("maleLockerKeyType"),
        ...(checkedBool("maleLockerKeyTypeOtherCheck")
          ? [value("maleLockerKeyTypeOther") || "その他"]
          : [])
      ],
      locker_wristband_type_male: [
        ...checkedValues("maleLockerWristbandType"),
        ...(checkedBool("maleLockerWristbandTypeOtherCheck")
          ? [value("maleLockerWristbandTypeOther") || "その他"]
          : [])
      ],
      locker_wristband_use_male: [
        ...checkedValues("maleLockerWristbandUse"),
        ...(checkedBool("maleLockerWristbandUseOtherCheck")
          ? [value("maleLockerWristbandUseOther") || "その他"]
          : [])
      ],
      locker_size_male: [
        ...checkedValues("maleLockerSize"),
        ...(checkedBool("maleLockerSizeOtherCheck")
          ? [value("maleLockerSizeOther") || "その他"]
          : [])
      ],
      locker_divider_male: radioValue("maleLockerDivider"),
      locker_hanger_male: radioValue("maleLockerHanger"),
      locker_small_item_box_male: radioValue("maleLockerSmallItemBox"),
      locker_valuables_male: radioValue("maleLockerValuables"),
      locker_rental_male: radioValue("maleLockerRental"),
      locker_suitcase_male: radioValue("maleLockerSuitcase"),
      locker_note_male: value("maleLockerNote"),

      // 👟 靴箱
      shoebox_count_male: value("maleShoeboxCount"),
      shoebox_type_male: [
        ...checkedValues("maleShoeboxType"),
        ...(checkedBool("maleShoeboxTypeOtherCheck")
          ? [value("maleShoeboxTypeOther") || "その他"]
          : [])
      ],
      shoebox_key_type_male: [
        ...checkedValues("maleShoeboxKeyType"),
        ...(checkedBool("maleShoeboxKeyTypeOtherCheck")
          ? [value("maleShoeboxKeyTypeOther") || "その他"]
          : [])
      ],
      shoebox_fee_male: radioValue("maleShoeboxFee"),
      shoebox_fee_yen_male: radioValue("maleShoeboxFee") === "有料" ? numberValue("maleShoeboxFeeYen") : null,
      shoebox_note_male: value("maleShoeboxNote"),

      // 🔐 ロッカー
      locker_count_female: value("femaleLockerCount"),
      locker_key_type_female: [
        ...checkedValues("femaleLockerKeyType"),
        ...(checkedBool("femaleLockerKeyTypeOtherCheck")
          ? [value("femaleLockerKeyTypeOther") || "その他"]
          : [])
      ],
      locker_wristband_type_female: [
        ...checkedValues("femaleLockerWristbandType"),
        ...(checkedBool("femaleLockerWristbandTypeOtherCheck")
          ? [value("femaleLockerWristbandTypeOther") || "その他"]
          : [])
      ],
      locker_wristband_use_female: [
        ...checkedValues("femaleLockerWristbandUse"),
        ...(checkedBool("femaleLockerWristbandUseOtherCheck")
          ? [value("femaleLockerWristbandUseOther") || "その他"]
          : [])
      ],
      locker_size_female: [
        ...checkedValues("femaleLockerSize"),
        ...(checkedBool("femaleLockerSizeOtherCheck")
          ? [value("femaleLockerSizeOther") || "その他"]
          : [])
      ],
      locker_divider_female: radioValue("femaleLockerDivider"),
      locker_hanger_female: radioValue("femaleLockerHanger"),
      locker_small_item_box_female: radioValue("femaleLockerSmallItemBox"),
      locker_valuables_female: radioValue("femaleLockerValuables"),
      locker_rental_female: radioValue("femaleLockerRental"),
      locker_suitcase_female: radioValue("femaleLockerSuitcase"),
      locker_note_female: value("femaleLockerNote"),

      // 👟 靴箱
      shoebox_count_female: value("femaleShoeboxCount"),
      shoebox_type_female: [
        ...checkedValues("femaleShoeboxType"),
        ...(checkedBool("femaleShoeboxTypeOtherCheck")
          ? [value("femaleShoeboxTypeOther") || "その他"]
          : [])
      ],
      shoebox_key_type_female: [
        ...checkedValues("femaleShoeboxKeyType"),
        ...(checkedBool("femaleShoeboxKeyTypeOtherCheck")
          ? [value("femaleShoeboxKeyTypeOther") || "その他"]
          : [])
      ],
      shoebox_fee_female: radioValue("femaleShoeboxFee"),
      shoebox_fee_yen_female: radioValue("femaleShoeboxFee") === "有料" ? numberValue("femaleShoeboxFeeYen") : null,
      shoebox_note_female: value("femaleShoeboxNote"),

      // 🚻 トイレ・バリアフリー
      toilet_location_lobby: radioValue("toiletLocationLobby"),
      toilet_mens_changing_room: radioValue("toiletMensChangingRoom"),
      toilet_womens_changing_room: radioValue("toiletWomensChangingRoom"),
      toilet_location_other: value("toiletLocationOther"),
      toilet_types: [
        ...checkedValues("toiletTypes"),
        ...(checkedBool("toiletTypesOtherCheck")
          ? [value("toiletTypesOther") || "その他"]
          : [])
      ],
      toilet_accessible: radioValue("toiletAccessible"),
      toilet_wheelchair: radioValue("toiletWheelchair"),
      toilet_ostomate: radioValue("toiletOstomate"),
      toilet_diaper_table: radioValue("toiletDiaperTable"),
      toilet_baby_chair_in_toilet: radioValue("toiletBabyChairInToilet"),
      toilet_slope: radioValue("toiletSlope"),
      toilet_elevator: radioValue("toiletElevator"),
      toilet_barrier_free_note: value("toiletBarrierFreeNote"),

      // 🍴 お食事処
      restaurant_status: radioValue("restaurantStatus"),
      restaurant_types: [
        ...checkedValues("restaurantTypes"),
        ...(checkedBool("restaurantTypesOtherCheck")
          ? [value("restaurantTypesOther") || "その他"]
          : [])
      ],
      restaurant_feature: value("restaurantFeature"),
      restaurant_hours_type: radioValue("restaurantHoursType"),
      restaurant_additional_hours: collectHoursRangeRows("restaurantAdditionalHoursRows", { withLastEntry: true, withDays: true }),
      restaurant_open_time: timeValue("restaurantOpenTime"),
      restaurant_close_time: timeValue("restaurantCloseTime"),
      restaurant_last_order: timeValue("restaurantLastOrder"),
      restaurant_payment: [
        ...checkedValues("restaurantPayment"),
        ...(checkedBool("restaurantPaymentOtherCheck")
          ? [value("restaurantPaymentOther") || "その他"]
          : [])
      ],
      restaurant_other_info: [
        ...checkedValues("restaurantOtherInfo"),
        ...(checkedBool("restaurantOtherInfoOtherCheck")
          ? [value("restaurantOtherInfoOther") || "その他"]
          : [])
      ],
      restaurant_note: value("restaurantNote"),

      // 🛋 休憩スペース
      rest_space_status: radioValue("restSpaceStatus"),
      rest_space_type: [
        ...checkedValues("restSpaceType"),
        ...(checkedBool("restSpaceTypeOtherCheck")
          ? [value("restSpaceTypeOther") || "その他"]
          : [])
      ],
      rest_space_condition: radioValue("restSpaceCondition"),
      rest_space_fee_type: radioValue("restSpaceFeeType"),
      rest_space_fee_amount: numberValue("restSpaceFeeAmount"),
      rest_space_hours_type: radioValue("restSpaceHoursType"),
      rest_space_hours: collectHoursRangeRows("restSpaceHoursRows", { withDays: true }),
      rest_space_hours_open: (collectHoursRangeRows("restSpaceHoursRows", { withDays: true })[0] || {}).open || null,
      rest_space_hours_close: (collectHoursRangeRows("restSpaceHoursRows", { withDays: true })[0] || {}).close || null,
      rest_space_pause_start: timeValue("restSpacePauseStart"),
      rest_space_pause_end: timeValue("restSpacePauseEnd"),
      afterbath_service_status: radioValue("afterBathServiceStatus"),
      afterbath_service_content: value("afterBathServiceContent") || null,
      afterbath_service_start: timeValue("afterBathServiceStart"),
      afterbath_service_end: timeValue("afterBathServiceEnd"),
      afterbath_service_note: value("afterBathServiceNote") || null,
      rest_space_per_person_type: radioValue("restSpacePerPersonType"),
      rest_space_per_person_minutes: numberValue("restSpacePerPersonMinutes"),
      rest_space_note: value("restSpaceNote"),

      // 💆‍♀️ マッサージ・リラクゼーション
      massage_status: radioValue("massageStatus"),
      massage_types: [
        ...checkedValues("massageTypes"),
        ...(checkedBool("massageTypesOtherCheck")
          ? [value("massageTypesOther") || "その他"]
          : [])
      ],
      massage_menu_fees: collectFeeRows3("massageFeeRows"),
      massage_hours_type: radioValue("massageHoursType"),
      massage_hours_open: timeValue("massageHoursOpen"),
      massage_hours_close: timeValue("massageHoursClose"),
      massage_pause_start: timeValue("massagePauseStart"),
      massage_pause_end: timeValue("massagePauseEnd"),
      massage_additional_hours: collectHoursRangeRows("massageAdditionalHoursRows", { withDays: true }),
      massage_chair_status: radioValue("massageChairStatus"),
      massage_chair_pause_start: timeValue("massageChairPauseStart"),
      massage_chair_pause_end: timeValue("massageChairPauseEnd"),
      massage_chair_count: numberValue("massageChairCount"),
      massage_chair_minutes: chairSpecialValue("massageChairMinutes"),
      massage_chair_price: chairSpecialValue("massageChairPrice"),
      massage_note: value("massageNote"),

      // 💬 レンタル・コワーキングスペース
      rental_space_status: radioValue("rentalSpaceStatus"),
      rental_space_pause_start: timeValue("rentalSpacePauseStart"),
      rental_space_pause_end: timeValue("rentalSpacePauseEnd"),
      coworking_pause_start: timeValue("coworkingPauseStart"),
      coworking_pause_end: timeValue("coworkingPauseEnd"),
      coworking_space_status: radioValue("coworkingSpaceStatus"),
      coworking_features: [
        ...checkedValues("coworkingFeatures"),
        ...(checkedBool("coworkingFeaturesOtherCheck")
          ? [value("coworkingFeaturesOther") || "その他"]
          : [])
      ],
      coworking_note: value("coworkingNote"),

      // 🥤 自動販売機
      vending_machine_status: radioValue("vendingMachineStatus"),
      vending_machine_types: [
        ...checkedValues("vendingMachineTypes"),
        ...(checkedBool("vendingMachineTypesOtherCheck")
          ? [value("vendingMachineTypesOther") || "その他"]
          : [])
      ],
      vending_machine_location: [
        ...checkedValues("vendingMachineLocation"),
        ...(checkedBool("vendingMachineLocationOtherCheck")
          ? [value("vendingMachineLocationOther") || "その他"]
          : [])
      ],
      recycle_box_status: radioValue("recycleBoxStatus"),
      vending_machine_note: value("vendingMachineNote"),

      // 🛍 売店コーナー
      shop_status: radioValue("shopStatus"),
      shop_items: [
        ...checkedValues("shopItems"),
        ...(checkedBool("shopItemsOtherCheck")
          ? [value("shopItemsOther") || "その他"]
          : [])
      ],
      shop_hours_type: radioValue("shopHoursType"),
      shop_hours_open: timeValue("shopHoursOpen"),
      shop_hours_close: timeValue("shopHoursClose"),
      shop_additional_hours: collectHoursRangeRows("shopAdditionalHoursRows", { withLastEntry: true, withDays: true }),
      convenience_store_status: radioValue("convenienceStoreStatus"),
      convenience_store_hours_type: radioValue("convenienceStoreHoursType"),
      convenience_store_hours: collectHoursRangeRows("convenienceStoreHoursRows", { withDays: true }),
      shop_payment: [
        ...checkedValues("shopPayment"),
        ...(checkedBool("shopPaymentOtherCheck")
          ? [value("shopPaymentOther") || "その他"]
          : [])
      ],
      shop_note: value("shopNote"),

      // その他の各種施設
      accommodation_status: radioValue("accommodationStatus"),
      ...collectAccommodation(),
      note_images: collectNoteImages(),
      ...collectFacilityExtras(),
      pool_facility_status: radioValue("poolFacilityStatus"),
      pool_water_temp: radioValue("poolWaterTemp"),
      pool_location: radioValue("poolLocation"),
      pool_swim_type: radioValue("poolSwimType"),
      pool_float_use: radioValue("poolFloatUse"),
      pool_float_rental: radioValue("poolFloatRental"),
      pool_handrail: radioValue("poolHandrail"),
      pool_pause_start: timeValue("poolPauseStart"),
      pool_pause_end: timeValue("poolPauseEnd"),
      game_corner_status: radioValue("gameCornerStatus"),
      kids_corner_status: radioValue("kidsCornerStatus"),
      table_tennis_status: radioValue("tableTennisStatus"),
      outdoor_facility_status: radioValue("outdoorFacilityStatus"),
      foot_bath_status: radioValue("footBathStatus"),
      ganbanyoku_status: radioValue("ganbanyokuStatus"),
      training_room_status: radioValue("trainingRoomStatus"),
      coin_laundry_status: radioValue("coinLaundryStatus"),
      beauty_salon_status: radioValue("beautySalonStatus"),
      spring_takeaway_status: radioValue("springTakeawayStatus"),
      spring_drinking_status: radioValue("springDrinkingStatus"),
      spring_drinking_note: radioValue("springDrinkingStatus") === "あり" ? (value("springDrinkingNote") || null) : null,
      black_vinegar_status: radioValue("blackVinegarStatus"),
      onsen_tamago_status: radioValue("onsenTamagoStatus"),
      wifi_facility: radioValue("wifiFacility"),
      wifi_fee_minutes: numberValue("wifiFeeMinutes"),
      wifi_fee_price: numberValue("wifiFeePrice"),
      charging_spot: radioValue("chargingSpot"),
      charging_fee_minutes: numberValue("chargingFeeMinutes"),
      charging_fee_price: numberValue("chargingFeePrice"),
      aed_facility_status: radioValue("aedFacilityStatus"),
      first_aid_room_status: radioValue("firstAidRoomStatus"),
      other_facility_note: value("otherFacilityNote"),

      // 🅿️ 駐車場・駐輪場
      parking_status: radioValue("parkingStatus"),
      parking_capacity: value("parkingCapacity"),
      parking_fee_type: radioValue("parkingFeeType"),
      parking_fee_amount: numberValue("parkingFeeAmount"),
      parking_conditions: [
        ...checkedValues("parkingConditions"),
        ...(checkedBool("parkingFreeHoursCheck") && value("parkingFreeHours")
          ? [`${value("parkingFreeHours")}分間無料`]
          : []),
        ...(checkedBool("parkingConditionsOtherCheck")
          ? [value("parkingConditionsOther") || "その他"]
          : [])
      ],
      parking_types: [
        ...checkedValues("parkingTypes"),
        ...(checkedBool("parkingTypesOtherCheck")
          ? [value("parkingTypesOther") || "その他"]
          : [])
      ],
      parking_accessible: [
        ...checkedValues("parkingAccessible"),
        ...(checkedBool("parkingAccessibleOtherCheck")
          ? [value("parkingAccessibleOther") || "その他"]
          : [])
      ],
      parking_temporary: radioValue("parkingTemporary"),
      motorcycle_parking: radioValue("motorcycleParking"),
      bicycle_parking: radioValue("bicycleParking"),
      parking_note: value("parkingNote"),

      // 📢 お知らせ・イベント情報
      notice_info: value("noticeInfo"),
      event_info: value("eventInfo"),
      bath_day_event_info: value("bathDayEventInfo") || null,
      bath_day_point_day: numberValue("bathDayPointMult") != null ? numberValue("bathDayPointDay") : null,
      bath_day_point_mult: numberValue("bathDayPointMult"),

      // ⭐️ ユーザー情報
      last_visit_date: dateValue("lastVisitDate"),
      last_info_check_date: dateValue("lastInfoCheckDate"),
      user_info_source: [
        ...checkedValues("userInfoSource"),
        ...(checkedBool("userInfoSourceOtherCheck")
          ? [value("userInfoSourceOther") || "その他"]
          : [])
      ],

      // 📍 位置情報・メモ

      lat: numberValue("lat"),
      lng: numberValue("lng"),
      google_maps_url: value("googleMapsUrl"),
      note: value("note"),

      // アプリ側で管理する情報
      updated_at: new Date().toISOString()
    };
  }

  // ---------------------------------------------------------
  // 編集用：フォームへの値の書き戻し
  // ---------------------------------------------------------

  // 入力した文字量に合わせて、改行できる入力欄の高さを自動で広げる
  function autosizeTextarea(el) {
    if (!el || el.tagName !== "TEXTAREA" || !el.classList.contains("auto-grow") || !el.offsetParent) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }
  function autosizeAllTextareas() {
    document.querySelectorAll("textarea.auto-grow").forEach(autosizeTextarea);
  }
  document.addEventListener("input", (e) => { if (e.target && e.target.classList && e.target.classList.contains("auto-grow")) autosizeTextarea(e.target); });
  document.addEventListener("click", () => setTimeout(autosizeAllTextareas, 60)); // タブ切り替え・「その他」表示時に高さを合わせる

  function setValue(id, val) {
    const el = $(id);
    if (!el) return;
    el.value = val ?? "";
    autosizeTextarea(el);
  }

  function setRadioValue(name, val) {
    if (!val) return;
    document.querySelectorAll(`input[name="${name}"]`).forEach((el) => {
      el.checked = el.value === val;
    });
    refreshTriToggles();
  }

  function setCheckboxGroup(name, knownValues, values, otherCheckId, otherInputId) {
    if (!Array.isArray(values) || !values.length) return;

    // 画面にある選択肢も「既知」に含める（一覧の書き漏れで「その他」に重複して入るのを防ぐ）
    const knownSet = new Set(knownValues);
    document.querySelectorAll(`input[name="${name}"]`).forEach((el) => {
      knownSet.add(el.value);
      el.checked = values.includes(el.value);
    });

    if (!otherCheckId) return;

    // 「その他」の欄は「、」区切りで保存されるので分けて調べ、選択肢と同じ語や重複は除く
    const otherValues = [...new Set(values.flatMap((v) => (knownSet.has(v) ? [] : String(v).split("、"))).map((x) => x.trim()).filter((x) => x && !knownSet.has(x)))];
    const otherCheck = $(otherCheckId);
    const otherInput = $(otherInputId);

    if (otherCheck && otherValues.length) {
      otherCheck.checked = true;
      otherCheck.dispatchEvent(new Event("change"));
    }
    if (otherInput && otherValues.length) {
      otherInput.value = otherValues.join("、");
    }
  }

  function setTimeValue(prefix, hhmm) {
    const nextBox = $(`${prefix}Next`);
    if (!hhmm) {
      if (nextBox) nextBox.checked = false;
      return;
    }
    const text = String(hhmm);
    if (nextBox) nextBox.checked = text.startsWith("翌");
    const [h, m] = text.replace(/^翌/, "").split(":");
    if ($(`${prefix}Hour`)) $(`${prefix}Hour`).value = h || "";
    if ($(`${prefix}Minute`)) $(`${prefix}Minute`).value = m || "";
  }

  function setDateValue(prefix, dateStr) {
    if (!dateStr) return;
    const [y, m, d] = dateStr.split("-");
    if ($(`${prefix}Year`)) $(`${prefix}Year`).value = y || "";
    if ($(`${prefix}Month`)) $(`${prefix}Month`).value = m ? String(Number(m)) : "";
    if ($(`${prefix}Day`)) $(`${prefix}Day`).value = d ? String(Number(d)) : "";
  }

  function populateFeeRows(containerId, fees) {
    const rows = $(containerId);
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(fees) || !fees.length) return;

    fees.forEach((f) =>
      addFeeRow(containerId, f.category || "", f.amount ?? "", { focus: false, kind: f.kind || "" })
    );
  }

  function populateRentalItems(containerId, items) {
    const rows = $(containerId);
    if (!rows) return;
    rows.innerHTML = "";
    if (!Array.isArray(items) || !items.length) return;

    items.forEach((raw) => {
      const km = /^【(一般|会員)】(.*)$/.exec(raw);
      const kind = km ? km[1] : "";
      const entry = km ? km[2] : raw;
      const match = /^(.*)（(\d+)円）$/.exec(entry);
      if (match) {
        addRentalRow(containerId, match[1], match[2], { focus: false, kind });
      } else {
        addRentalRow(containerId, entry, "", { focus: false, kind });
      }
    });
  }

  // ---------------------------------------------------------
  // 「あり」を選んだ時だけ続きの項目を表示する（サウナ・水風呂・ととのいスペース・
  // お食事処・自動販売機・売店コーナー・休憩スペース・マッサージ・レンタルスペース）
  // ---------------------------------------------------------
  const CONDITIONAL_GROUPS = [
    ["maleSaunaFacility", "maleSaunaDetailWrap"],
    ["femaleSaunaFacility", "femaleSaunaDetailWrap"],
    ["maleColdBathAvailability", "maleColdBathDetailWrap"],
    ["femaleColdBathAvailability", "femaleColdBathDetailWrap"],
    ["maleTonoiSpace", "maleTonoiSpaceDetailWrap"],
    ["femaleTonoiSpace", "femaleTonoiSpaceDetailWrap"],
    ["restaurantStatus", "restaurantDetailWrap"],
    ["vendingMachineStatus", "vendingMachineDetailWrap"],
    ["shopStatus", "shopDetailWrap"],
    ["restSpaceStatus", "restSpaceDetailWrap"],
    ["massageStatus", "massageDetailWrap"],
    ["rentalSpaceStatus", "rentalSpaceDetailWrap"],
    ["poolFacilityStatus", "poolDetailWrap"],
    ["accommodationStatus", "accommodationDetailWrap"],
    ["massageChairStatus", "massageChairDetailWrap"],
    ["afterBathServiceStatus", "afterBathServiceWrap"],
    ["springDrinkingStatus", "springDrinkingDetailWrap"],
    ["maleBathMural", "maleBathMuralDetailsWrap"],
    ["maleSaunaMatRental", "maleSaunaMatDetailsWrap"],
    ["femaleBathMural", "femaleBathMuralDetailsWrap"],
    ["femaleSaunaMatRental", "femaleSaunaMatDetailsWrap"],
    ["maleSaunaLoyly", "maleSaunaLoylyDetailsWrap"],
    ["femaleSaunaLoyly", "femaleSaunaLoylyDetailsWrap"],
    ["maleToriToiChair", "maleToriToiChairDetailWrap"],
    ["maleReclineChair", "maleReclineChairDetailWrap"],
    ["maleInfinityChair", "maleInfinityChairDetailWrap"],
    ["maleBench", "maleBenchDetailWrap"],
    ["maleDeckChair", "maleDeckChairDetailWrap"],
    ["maleLayingSpace", "maleLayingSpaceDetailWrap"],
    ["femaleToriToiChair", "femaleToriToiChairDetailWrap"],
    ["femaleReclineChair", "femaleReclineChairDetailWrap"],
    ["femaleInfinityChair", "femaleInfinityChairDetailWrap"],
    ["femaleBench", "femaleBenchDetailWrap"],
    ["femaleDeckChair", "femaleDeckChairDetailWrap"],
    ["femaleLayingSpace", "femaleLayingSpaceDetailWrap"],
    ["pointCard", "pointCardWrap"],
    ["membershipCard", "membershipCardWrap"],
    ["moneyChangerStatus", "moneyChangerWrap"],
    ["maleDryerFee", "maleDryerFeeWrap", "有料"],
    ["maleShoeboxFee", "maleShoeboxFeeWrap", "有料"],
    ["femaleDryerFee", "femaleDryerFeeWrap", "有料"],
    ["femaleShoeboxFee", "femaleShoeboxFeeWrap", "有料"]
  ];

  // pH値の性質：2つまで選択可。「不明」は単独（選ぶと他が外れる／他を選ぶと外れる）
  const SPRING_PH_NATURES = ["アルカリ性", "弱アルカリ性", "中性", "弱酸性", "酸性"];
  function updateSpringPhNatureUI(changed) {
    const boxes = Array.from(document.querySelectorAll('input[name="springPhNature"]'));
    const unknown = boxes.find((b) => b.value === "不明");
    const normals = boxes.filter((b) => b.value !== "不明");
    if (changed && unknown) {
      if (changed === unknown && unknown.checked) normals.forEach((b) => (b.checked = false));
      else if (changed !== unknown && changed.checked) unknown.checked = false;
    }
    const selected = normals.filter((b) => b.checked).length;
    normals.forEach((b) => {
      b.disabled = !b.checked && selected >= 2; // 2つ選んだら、残りは選べなくなる
    });
  }
  document.querySelectorAll('input[name="springPhNature"]').forEach((box) => {
    box.addEventListener("change", () => updateSpringPhNatureUI(box));
  });
  // 浸透圧：1つだけ選択（もう一度押すと解除）
  document.querySelectorAll('input[name="springOsmotic"]').forEach((box) => {
    box.addEventListener("change", () => {
      if (box.checked) document.querySelectorAll('input[name="springOsmotic"]').forEach((o) => { if (o !== box) o.checked = false; });
    });
  });
  const OSM_CLASS = { "低張性": "osm-red", "等張性": "osm-yellow", "高張性": "osm-blue" };
  const osmChip = (n) => `<span class="usage-chip osm-chip ${OSM_CLASS[n] || ""}">${escapeHtml(n)}</span>`;

  // 泉温の分類（温泉法の区分）：25℃未満 冷鉱泉／25〜34℃未満 低温泉／34〜42℃未満 温泉／42℃以上 高温泉
  function tempNatureOf(v) {
    const n = Number(v);
    if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return "";
    if (n < 25) return "冷鉱泉";
    if (n < 34) return "低温泉";
    if (n < 42) return "温泉";
    return "高温泉";
  }
  const TEMP_CLASS = { "冷鉱泉": "tp-sky", "低温泉": "tp-green", "温泉": "tp-yellow", "高温泉": "tp-orange" };
  const TEMP_ORDER = ["冷鉱泉", "低温泉", "温泉", "高温泉"];
  const tempChip = (n) => `<span class="usage-chip temp-chip ${TEMP_CLASS[n] || ""}">${escapeHtml(n)}</span>`;
  // 数値＋バッジ（範囲のときは、両端の区分を「〜」でつなぐ）
  function tempValueHtml(numText, values) {
    const natures = [];
    values.forEach((v) => { const n = tempNatureOf(v); if (n && !natures.includes(n)) natures.push(n); });
    natures.sort((p, q) => TEMP_ORDER.indexOf(p) - TEMP_ORDER.indexOf(q));
    return `<span class="ph-wrap"><span class="ph-num">${escapeHtml(numText)}</span><span class="ph-chips">${natures.map(tempChip).join('<span class="ph-sep">〜</span>')}</span></span>`;
  }

  function springPhNatureText(list) {
    if (!Array.isArray(list) || !list.length) return "";
    if (list.includes("不明")) return "不明";
    // アルカリ性 → 酸性 の順に並べ、2つなら「アルカリ性〜中性」のように表示する
    return SPRING_PH_NATURES.filter((n) => list.includes(n)).join("〜");
  }
  const PH_CLASS = { "アルカリ性": "ph-blue", "弱アルカリ性": "ph-sky", "中性": "ph-green", "弱酸性": "ph-orange", "酸性": "ph-pink", "不明": "ph-gray" };
  const phChip = (n) => `<span class="usage-chip ph-chip ${PH_CLASS[n] || "ph-gray"}">${escapeHtml(n)}</span>`;
  // 数値からの区分（温泉の分類：酸性 pH3未満／弱酸性 3以上6未満／中性 6以上7.5未満／弱アルカリ性 7.5以上8.5未満／アルカリ性 8.5以上）
  function phNatureOf(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "";
    if (n < 3) return "酸性";
    if (n < 6) return "弱酸性";
    if (n < 7.5) return "中性";
    if (n < 8.5) return "弱アルカリ性";
    return "アルカリ性";
  }
  // 詳細：「7.2　［中性］」のように、数値とバッジを並べる
  function springPhHtml(item) {
    const num = item.spring_ph !== null && item.spring_ph !== undefined && item.spring_ph !== "" ? escapeHtml(String(item.spring_ph)) : "";
    const list = Array.isArray(item.spring_ph_nature) ? item.spring_ph_nature : [];
    const natures = list.includes("不明") ? ["不明"] : SPRING_PH_NATURES.filter((n) => list.includes(n));
    const chips = natures.map(phChip).join('<span class="ph-sep">〜</span>');
    return `<span class="ph-wrap">${num ? `<span class="ph-num">${num}</span>` : ""}<span class="ph-chips">${chips}</span></span>`;
  }
  function springPhDisplay(item) {
    const num = item.spring_ph !== null && item.spring_ph !== undefined && item.spring_ph !== "" ? String(item.spring_ph) : "";
    const nature = springPhNatureText(item.spring_ph_nature);
    if (num && nature && nature !== "不明") return `${num}（${nature}）`;
    return num || nature;
  }

  // ---------------------------------------------------------
  // 営業時間の4ブロック（曜日別・宿泊者限定・朝風呂・その他）の「あり」
  // 以前のデータ（チェック項目がなかった頃）は、内容が入っていれば「あり」として扱う
  // ---------------------------------------------------------
  const HOURS_SECTIONS = {
    weekday: { flag: "weekday_hours_enabled", check: "hasWeekdayHours", wrap: "weekdayHoursSectionWrap" },
    overnight: { flag: "overnight_hours_enabled", check: "hasOvernightHours", wrap: "overnightHoursSectionWrap" },
    morning: { flag: "morning_bath_enabled", check: "hasMorningBath", wrap: "morningBathSectionWrap" },
    other: { flag: "other_hours_enabled", check: "hasOtherHours", wrap: "otherHoursSectionWrap" }
  };
  function hoursSectionHasData(item, kind) {
    const has = (v) => (Array.isArray(v) ? v.length > 0 : !!v);
    if (kind === "weekday") {
      return !!item.weekday_hours_overrides && Object.keys(item.weekday_hours_overrides).length > 0;
    }
    const keys = {
      overnight: ["overnight_open_time", "overnight_close_time", "overnight_last_entry", "overnight_days", "overnight_additional_hours"],
      morning: ["morning_bath_open_time", "morning_bath_close_time", "morning_bath_last_entry", "morning_bath_days", "morning_bath_additional_hours"],
      other: ["other_hours_label", "other_hours_open_time", "other_hours_close_time", "other_hours_last_entry", "other_hours_days", "other_hours_additional_hours"]
    }[kind];
    return keys.some((k) => has(item[k]));
  }
  function hoursSectionEnabled(item, kind) {
    const flag = item[HOURS_SECTIONS[kind].flag];
    if (flag === true) return true;
    if (flag === false) return false;
    return hoursSectionHasData(item, kind);
  }
  document.querySelectorAll("#hasWeekdayHours, #hasOvernightHours, #hasMorningBath, #hasOtherHours").forEach((box) => {
    box.addEventListener("change", () => updateConditionalGroups());
  });

  // 追加の営業時間（例：「11:00〜14:00　17:00〜翌1:00」）
  function convenienceHoursRow(item) {
    const t = item.convenience_store_hours_type;
    const m = { "24時間営業": "c-yellow", "施設の営業時間と同じ": "c-blue", "営業時間あり": "c-red" }[t];
    if (!m) return detailField("🕒 営業時間（コンビニ）", t);
    const txt = t === "営業時間あり" ? additionalHoursHtml(item.convenience_store_hours) : "";
    return detailRow("🕒 営業時間（コンビニ）", `<span class="conv-val"><span class="usage-chip ${m}">${escapeHtml(t)}</span>${txt ? `<span class="fee-txt add-hours">${txt}</span>` : ""}</span>`, "hours-d conv-row");
  }
  // 追加の営業時間：時間帯ごとに1行、ラストオーダー等は2行目（右詰め）
  // 休憩スペースの利用時間：旧データ（開始・終了だけ）も1行の時間帯として扱う
  const REST_HOURS_NORM = { "営業時間内": "施設の営業時間と同じ", "24時間利用": "24時間営業", "利用時間あり": "営業時間あり" };
  function restSpaceHoursList(item) {
    if (Array.isArray(item.rest_space_hours) && item.rest_space_hours.length) return item.rest_space_hours;
    if (item.rest_space_hours_open || item.rest_space_hours_close) return [{ open: item.rest_space_hours_open || "", close: item.rest_space_hours_close || "" }];
    return [];
  }
  const MISC_CHIPS = {
    temp: { "温水": ["c-orange", "温水"], "冷水": ["c-blue", "冷水"] },
    loc: { "屋内": ["c-lime", "屋内"], "屋外": ["c-sky", "屋外"] },
    swim: { "遊泳可能": ["c-blue", "🙆🏻‍♀️ 遊泳可能"], "遊泳禁止（リハビリ・歩行用）": ["c-red", "🙅🏻‍♀️ 遊泳禁止（リハビリ・歩行用）"] },
    use: { "可能": ["c-blue", "🙆🏻‍♀️ 可能"], "禁止": ["c-red", "🙅🏻‍♀️ 禁止"] },
    rental: { "貸し出しあり": ["c-blue", "🙆🏻‍♀️ 貸し出しあり"], "持ち込みのみ": ["c-red", "🙅🏻‍♀️ 持ち込みのみ"] },
    fee: { "無料": ["c-blue", "無料"], "有料": ["c-yellow", "有料"], "なし": ["c-red", "🙅🏻‍♀️ なし"] }
  };
  function miscChip(kind, v) {
    const m = MISC_CHIPS[kind][v];
    return m ? chipHtml(m[0], m[1]) : triChipHtml("不明");
  }
  function miscFeeText(min, price) {
    if (min == null && price == null) return "";
    return `${wheelText(min, 120, "分") || "?分"}${"\u00a0\u00a0"}${wheelText(price, 1000, "円") || "?円"}`;
  }
  // 駐車場の利用条件：旧「◯時間無料」は「◯分間無料」に読み替える
  function parkingConditionList(list) {
    if (!Array.isArray(list)) return list;
    return list.map((v) => {
      const m = /^(\d+)(時間|分間)無料$/.exec(v);
      if (!m) return v;
      const mins = m[2] === "時間" ? Number(m[1]) * 60 : Number(m[1]);
      return mins >= 120 ? "120分以上無料" : `${mins}分間無料`;
    }).sort((x, y) => {
      // 「◯分間無料」は「施設利用者無料」の次に表示する
      const rank = (v) => (v === "施設利用者無料" ? 0 : /分(間|以上)無料$/.test(v) ? 1 : 2);
      return rank(x) - rank(y);
    });
  }
  function parkingBadge(v) {
    if (v === "施設利用者無料" || /分(間|以上)無料$/.test(v)) return { cls: "pk-blue" };
    if (v === "サービス券あり") return { cls: "pk-green" };
    if (v === "特になし") return { cls: "pk-blue", text: "🙆🏻‍♀️ 特になし" };
    return {};
  }
  // 休憩スペース・マッサージ用のバッジ
  const chipHtml = (cls, t) => `<span class="usage-chip ${cls}">${escapeHtml(t)}</span>`;
  const REST_CHIPS = {
    cond: { "条件なし": ["c-purple", "🙆🏻‍♀️ 条件なし"], "男女共用": ["c-purple", "🙆🏻‍♀️ 条件なし"], "男性専用": ["c-blue", "🚹 男性専用"], "女性専用": ["c-pink", "🚺 女性専用"] },
    fee: { "無料": ["c-sky", "🙆🏻‍♀️ 無料"], "別料金": ["c-yellow", "💰 別料金"], "その他": ["c-neutral", "その他"], "入館料に含む": ["c-neutral", "入館料に含む"] },
    per: { "時間指定": ["c-red", "⏰ 時間指定"], "制限なし": ["c-blue", "🙆🏻‍♀️ 制限なし"] },
    hours: { "24時間営業": ["c-yellow", "24時間営業"], "施設の営業時間と同じ": ["c-blue", "施設の営業時間と同じ"], "営業時間あり": ["c-red", "営業時間あり"] }
  };
  function restChip(kind, v) {
    const m = REST_CHIPS[kind][v];
    return m ? chipHtml(m[0], m[1]) : triChipHtml("不明");
  }
  // 利用時間・営業時間：バッジ＋時間帯（1行ずつ・右詰め）
  function hoursTypeRow(label, t, list) {
    const html = t === "営業時間あり" ? additionalHoursHtml(list) : "";
    return detailRow(label, `<span class="conv-val">${restChip("hours", t)}${html ? `<span class="fee-txt add-hours">${html}</span>` : ""}</span>`, "hours-d conv-row");
  }
  // 「◯台」「20台以上」のように、ホイールの最大値は「以上」を付けて表示する
  const wheelText = (v, max, unit) => (v == null || v === "" ? "" : Number(v) === max ? `${max}${unit}以上` : `${v}${unit}`);
  function additionalHoursHtml(list, loLabel = "") {
    if (!Array.isArray(list)) return "";
    return list.filter((w) => w && (w.open || w.close)).map((w) =>
      `<span class="ah-range">${Array.isArray(w.days) && w.days.length ? `<span class="ah-days">${[sortDays(w.days).filter((d) => d !== "祝").join("・") ? `${sortDays(w.days).filter((d) => d !== "祝").join("・")}曜` : "", w.days.includes("祝") ? "祝日" : ""].filter(Boolean).join("・")}</span>` : ""}<span class="ah-t">${escapeHtml(ft(w.open) || "?")} 〜 ${escapeHtml(ft(w.close) || "?")}</span>${loLabel && w.lastEntry ? `<span class="ah-lo">（${escapeHtml(loLabel)}  ${escapeHtml(ft(w.lastEntry))}）</span>` : ""}</span>`
    ).join("");
  }
  function additionalHoursText(list, loLabel = "") {
    if (!Array.isArray(list)) return "";
    return list
      .filter((w) => w && (w.open || w.close))
      .map((w) => `${ft(w.open) || "?"} 〜 ${ft(w.close) || "?"}${loLabel && w.lastEntry ? `（${loLabel}${ft(w.lastEntry)}）` : ""}`)
      .join("　");
  }

  // 休止時間の表示用（例：「12:00〜14:00」）
  function pauseRangeText(start, end) {
    if (!start && !end) return "";
    return `${ft(start) || "?"} 〜 ${ft(end) || "?"}`;
  }

  function updateConditionalGroups() {
    refreshWheelFields();
    refreshTriToggles();
    updateSpringPhNatureUI(null);
    Object.values(HOURS_SECTIONS).forEach((s) => {
      $(s.wrap)?.classList.toggle("hidden", !checkedBool(s.check));
    });
    // ストーブは「ストーブタイプが不明以外」のときに詳細を表示
    ["male", "female"].forEach((g) => {
      $(`${g}SaunaStoveDetailsWrap`)?.classList.toggle("hidden", !checkedValues(`${g}SaunaStoveTypeSel`).length && !checkedBool(`${g}SaunaStoveTypeOtherCheck`));
    });
    syncMembershipFee();
    CONDITIONAL_GROUPS.forEach(([name, wrapId, onValue]) => {
      $(wrapId)?.classList.toggle("hidden", radioValue(name) !== (onValue || "あり"));
    });
  }

  ["maleSaunaStoveTypeSel", "femaleSaunaStoveTypeSel"].forEach((name) => {
    document.querySelectorAll(`input[name="${name}"]`).forEach((box) => {
      box.addEventListener("change", updateConditionalGroups);
    });
  });
  ["maleSaunaStoveTypeOtherCheck", "femaleSaunaStoveTypeOtherCheck"].forEach((id) => {
    $(id)?.addEventListener("change", (ev) => {
      $(id.replace("Check", ""))?.classList.toggle("hidden", !ev.target.checked);
      updateConditionalGroups();
    });
  });
  CONDITIONAL_GROUPS.forEach(([name]) => {
    document.querySelectorAll(`input[name="${name}"]`).forEach((radio) => {
      radio.addEventListener("change", updateConditionalGroups);
    });
  });

  function populateForm(item) {
    setValue("name", item.name);
    setValue("nameKana", item.name_kana);
    setValue("prefecture", item.prefecture);
    populateAreaOptions(item.prefecture, item.area);

    if (item.business_type && !BUSINESS_TYPE_STYLES[item.business_type]) {
      setValue("businessType", "その他");
      setValue("businessTypeOther", item.business_type);
      $("businessTypeOtherWrap")?.classList.remove("hidden");
    } else {
      setValue("businessType", item.business_type);
    }

    setCheckboxGroup(
      "usage",
      ["日帰り入浴可", "宿泊者のみ", "会員制", "要予約", "要確認", "男性専用", "女性専用", "水着着用"],
      item.usage,
      "usageOtherCheck",
      "usageOther"
    );

    setValue("address", item.address);
    setValue("phone", item.phone);

    const springTypeKnown = ["不明", "天然温泉", "人工温泉", "天然温泉 + 人工温泉"];
    if (springTypeKnown.includes(item.spring_type)) {
      setRadioValue("springType", item.spring_type);
    } else if (item.spring_type) {
      setRadioValue("springType", "その他");
      setValue("springTypeOther", item.spring_type);
      $("springTypeOther")?.classList.remove("hidden");
    }

    const sourceTypeKnown = ["不明", "自家源泉", "共同源泉", "引湯", "運び湯"];
    if (sourceTypeKnown.includes(item.source_type)) {
      setRadioValue("sourceType", item.source_type);
    } else if (item.source_type) {
      setRadioValue("sourceType", "その他");
      setValue("sourceTypeOther", item.source_type);
      $("sourceTypeOther")?.classList.remove("hidden");
    }
    setValue("nearestStation", item.nearest_station);
    setValue("accessMethod", item.access_method);

    if (item.is_24_hours) {
      $("is24Hours").checked = true;
      setNormalHoursHidden(true);
    }
    setTimeValue("openTime", item.open_time);
    setTimeValue("closeTime", item.close_time);
    Object.keys(HOURS_SECTIONS).forEach((kind) => {
      const box = $(HOURS_SECTIONS[kind].check);
      if (box) box.checked = hoursSectionEnabled(item, kind);
    });
    setTimeValue("pauseStart", item.pause_start_time);
    setTimeValue("pauseEnd", item.pause_end_time);
    setTimeValue("lastEntry", item.last_entry);
    if (Array.isArray(item.closed_days)) {
      document.querySelectorAll('input[name="closedDay"]').forEach((el) => {
        el.checked = item.closed_days.includes(el.value);
      });
    }
    if (item.is_temp_closed) $("tempClosed").checked = true;
    setValue("tempClosedDetail", item.temp_closed_detail);
    if (item.is_closed) $("closedPermanently").checked = true;
    setTimeValue("overnightOpen", item.overnight_open_time);
    setTimeValue("overnightClose", item.overnight_close_time);
    setTimeValue("overnightLastEntry", item.overnight_last_entry);
    setCheckboxGroup("overnightDays", ["日", "月", "火", "水", "木", "金", "土", "祝"], item.overnight_days);
    populateHoursRangeRows("overnightAdditionalHoursRows", item.overnight_additional_hours, { withLastEntry: true, withDays: true });
    setTimeValue("morningBathOpen", item.morning_bath_open_time);
    setTimeValue("morningBathClose", item.morning_bath_close_time);
    setTimeValue("morningBathLastEntry", item.morning_bath_last_entry);
    setCheckboxGroup("morningBathDays", ["日", "月", "火", "水", "木", "金", "土", "祝"], item.morning_bath_days);
    populateHoursRangeRows("morningBathAdditionalHoursRows", item.morning_bath_additional_hours, { withLastEntry: true, withDays: true });
    setValue("otherHoursLabel", item.other_hours_label);
    setTimeValue("otherHoursOpen", item.other_hours_open_time);
    setTimeValue("otherHoursClose", item.other_hours_close_time);
    setTimeValue("otherHoursLastEntry", item.other_hours_last_entry);
    setCheckboxGroup("otherHoursDays", ["日", "月", "火", "水", "木", "金", "土", "祝"], item.other_hours_days);
    populateHoursRangeRows("otherHoursAdditionalHoursRows", item.other_hours_additional_hours, { withLastEntry: true, withDays: true });
    if (Array.isArray(item.closed_nth_weeks) && item.closed_nth_weeks.length) {
      $("closedNthWeekdayEnabled").checked = true;
      $("closedNthWeekdayWrap")?.classList.remove("hidden");
      setCheckboxGroup("closedNthWeek", ["第1", "第2", "第3", "第4", "第5", "最終"], item.closed_nth_weeks);
    }
    setValue("closedNthWeekday", item.closed_nth_weekday);
    if (item.closed_monthly_dates) {
      $("closedMonthlyDatesEnabled").checked = true;
      $("closedMonthlyDatesWrap")?.classList.remove("hidden");
      setValue("closedMonthlyDates", item.closed_monthly_dates);
    }
    if (item.closed_irregular) $("closedIrregular").checked = true;
    if (item.closed_calendar_based) $("closedCalendarBased").checked = true;
    setRadioValue("closedObonStatus", item.closed_obon_status || "不明");
    if ($("closedObonShort")) $("closedObonShort").checked = !!item.closed_obon_short;
    setValue("closedObonStart", item.closed_obon_start || "");
    setValue("closedObonEnd", item.closed_obon_end || "");
    $("closedObonWrap")?.classList.toggle("hidden", item.closed_obon_status !== "あり");
    setRadioValue("closedNewyearStatus", item.closed_newyear_status || "不明");
    if ($("closedNewyearShort")) $("closedNewyearShort").checked = !!item.closed_newyear_short;
    setValue("closedNewyearStart", item.closed_newyear_start || "");
    setValue("closedNewyearEnd", item.closed_newyear_end || "");
    $("closedNewyearWrap")?.classList.toggle("hidden", item.closed_newyear_status !== "あり");
    refreshWheelFields();
    setRadioValue("closedHolidayRule", item.closed_holiday_rule || "");
    setValue("closedDayPatternNote", item.closed_day_pattern_note);
    setValue("closedDaysNote", item.closed_days_note);
    (() => {
      const dayChars = { sun: "日", mon: "月", tue: "火", wed: "水", thu: "木", fri: "金", sat: "土", holiday: "祝" };
      const overrides = item.weekday_hours_overrides || {};
      Object.entries(dayChars).forEach(([code, ch]) => {
        const entry = overrides[ch];
        if (entry) {
          if ($(`weekdayHoursEnabled_${code}`)) $(`weekdayHoursEnabled_${code}`).checked = true;
          $(`weekdayHoursWrap_${code}`)?.classList.remove("hidden");
          setTimeValue(`weekdayHoursOpen_${code}`, entry.open);
          setTimeValue(`weekdayHoursClose_${code}`, entry.close);
          setTimeValue(`weekdayHoursLastEntry_${code}`, entry.lastEntry);
          const nthList = Array.isArray(entry.nth) ? entry.nth.map(Number) : [];
          document.querySelectorAll(`input[name="weekdayHoursNth_${code}"]`).forEach((el) => { el.checked = nthList.includes(Number(el.value)); });
        }
      });
    })();
    setValue("hoursNote", item.hours_note);

    populateFeeRows("bathFeeRows", item.bath_fees);
    populateTicketFeeRows("ticketFeeRows", item.ticket_fees);
    populateFeeRows("disabilityFeeRows", item.disability_fees);
    populateFeeRows("privateBathFeeRows", item.private_bath_fees);
    populatePrivateBath(item);
    populateAccommodation(item);
    populateNoteImages(item);
    setValue("disabilityFeeNote", item.disability_fee_note);
    populateBenefitRows("memberBenefitRows", item.member_benefits);
    populateBenefitRows("specialCouponRows", item.special_coupons);
    setValue("discountSupplementaryNote", item.discount_supplementary_note);
    populateFeeRows("otherFeeRows", item.other_fees);

    setCheckboxGroup(
      "purchaseMethod",
      ["券売機", "受付購入", "インターネット予約"],
      item.purchase_method,
      "purchaseMethodOtherCheck",
      "purchaseMethodOther"
    );

    setCheckboxGroup(
      "payment",
      ["現金決済", "クレジットカード", "PayPay", "楽天ペイ", "d払い", "au PAY", "QUICPay", "iD", "WAON", "楽天Edy", "交通系電子マネー"],
      item.payment,
      "paymentOtherCheck",
      "paymentOther"
    );

    setRadioValue("pointCard", item.point_card);
    setRadioValue("membershipCard", item.membership_card);
    populatePointEarn(item.point_card_earn);
    populateMemberPerks(item.membership_perks);
    setValue("membershipTermsUrl", item.membership_terms_url);
    setValue("membershipTermsNote", item.membership_terms_note);
    populatePointRewards(item.point_card_rewards);
    populateBonusPoints(item.bonus_point_days);
    setValue("membershipFeeOther", item.membership_fee_other);
    restoreMembershipFee(item);
    setRadioValue("wristbandPayment", item.wristband_payment);
    setRadioValue("moneyChangerStatus", item.money_changer_status);
    setCheckboxGroup("moneyChangerPlace", ["ロビー・受付", "休憩施設", "更衣室内"], item.money_changer_place, "moneyChangerPlaceOtherCheck", "moneyChangerPlaceOther");
    setValue("priceNote", item.price_note);

    setValue("website", item.website);
    setValue("instagram", item.instagram);
    setValue("twitter", item.twitter);
    setValue("facebook", item.facebook);

    setCheckboxGroup(
      "maleBathShape",
      ["大浴場", "個別風呂", "露天風呂・半露天風呂", "展望風呂", "貸切風呂", "家族風呂", "内湯（宿泊者限定）", "壺湯", "釜風呂", "檜風呂", "岩風呂・石風呂", "寝湯・寝ころび湯", "立ち湯", "腰掛け湯", "洞窟風呂", "海水風呂", "五右衛門風呂", "木風呂"],
      item.bath_shape_male,
      "maleBathShapeOtherCheck",
      "maleBathShapeOther"
    );
    setCheckboxGroup(
      "maleBathFunction",
      ["炭酸泉・人工炭酸泉", "電気風呂", "ジェットバス", "バイブラバス", "打たせ湯", "薬湯", "香り湯", "源泉掛け流し浴槽", "循環浴槽", "加温浴槽", "高温湯", "ぬるま湯", "水風呂", "冷泉湯", "砂湯", "泥湯"],
      item.bath_function_male,
      "maleBathFunctionOtherCheck",
      "maleBathFunctionOther"
    );
    setCheckboxGroup(
      "maleBathLocation",
      ["固定", "日替わり", "週替わり", "隔週", "時間交代制", "男湯のみ", "女湯のみ", "混浴"],
      item.bath_location_male,
      "maleBathLocationOtherCheck",
      "maleBathLocationOther"
    );
    setRadioValue("maleBathHandrail", item.bath_handrail_male);
    setRadioValue("maleToiletryShelf", item.toiletry_shelf_male);
    setRadioValue("maleBathAnteroom", item.bath_anteroom_male);
    setRadioValue("maleBathDrinkingWater", item.bath_drinking_water_male);
    setRadioValue("maleBathMural", item.bath_mural_male);
    setCheckboxGroup("maleBathMuralType", ["タイルアート", "ペンキ絵", "陶板画・陶磁器装飾", "レリーフ・立体装飾", "ステンドグラス", "ガラスモザイク", "石材装飾", "木彫・木製装飾", "解説パネル（温泉・地域・歴史など）"], item.bath_mural_type_male, "maleBathMuralTypeOtherCheck", "maleBathMuralTypeOther");
    setCheckboxGroup("maleBathMuralMotif", ["自然・風景", "海・水辺", "花・植物", "動物・生き物", "建築・名所", "人物", "神話・伝説", "幾何学模様", "抽象・芸術"], item.bath_mural_motif_male, "maleBathMuralMotifOtherCheck", "maleBathMuralMotifOther");
    setCheckboxGroup("maleBathMuralPlace", ["浴室壁面", "浴槽周辺", "浴室天井", "窓・開口部"], item.bath_mural_place_male, "maleBathMuralPlaceOtherCheck", "maleBathMuralPlaceOther");
    setRadioValue("maleBathEvent", item.bath_event_male);
    setValue("maleBathEventDetail", item.bath_event_detail_male);
    setRadioValue("maleBathToys", item.bath_toys_male);
    setValue("maleBathToysDetail", item.bath_toys_detail_male);
    setValue("maleBathNote", item.bath_note_male);
    setCheckboxGroup(
      "femaleBathShape",
      ["大浴場", "個別風呂", "露天風呂・半露天風呂", "展望風呂", "貸切風呂", "家族風呂", "内湯（宿泊者限定）", "壺湯", "釜風呂", "檜風呂", "岩風呂・石風呂", "寝湯・寝ころび湯", "立ち湯", "腰掛け湯", "洞窟風呂", "海水風呂", "五右衛門風呂", "木風呂"],
      item.bath_shape_female,
      "femaleBathShapeOtherCheck",
      "femaleBathShapeOther"
    );
    setCheckboxGroup(
      "femaleBathFunction",
      ["炭酸泉・人工炭酸泉", "電気風呂", "ジェットバス", "バイブラバス", "打たせ湯", "薬湯", "香り湯", "源泉掛け流し浴槽", "循環浴槽", "加温浴槽", "高温湯", "ぬるま湯", "水風呂", "冷泉湯", "砂湯", "泥湯"],
      item.bath_function_female,
      "femaleBathFunctionOtherCheck",
      "femaleBathFunctionOther"
    );
    setCheckboxGroup(
      "femaleBathLocation",
      ["固定", "日替わり", "週替わり", "隔週", "時間交代制", "男湯のみ", "女湯のみ", "混浴"],
      item.bath_location_female,
      "femaleBathLocationOtherCheck",
      "femaleBathLocationOther"
    );
    setRadioValue("femaleBathHandrail", item.bath_handrail_female);
    setRadioValue("femaleToiletryShelf", item.toiletry_shelf_female);
    setRadioValue("femaleBathAnteroom", item.bath_anteroom_female);
    setRadioValue("femaleBathDrinkingWater", item.bath_drinking_water_female);
    setRadioValue("femaleBathMural", item.bath_mural_female);
    setCheckboxGroup("femaleBathMuralType", ["タイルアート", "ペンキ絵", "陶板画・陶磁器装飾", "レリーフ・立体装飾", "ステンドグラス", "ガラスモザイク", "石材装飾", "木彫・木製装飾", "解説パネル（温泉・地域・歴史など）"], item.bath_mural_type_female, "femaleBathMuralTypeOtherCheck", "femaleBathMuralTypeOther");
    setCheckboxGroup("femaleBathMuralMotif", ["自然・風景", "海・水辺", "花・植物", "動物・生き物", "建築・名所", "人物", "神話・伝説", "幾何学模様", "抽象・芸術"], item.bath_mural_motif_female, "femaleBathMuralMotifOtherCheck", "femaleBathMuralMotifOther");
    setCheckboxGroup("femaleBathMuralPlace", ["浴室壁面", "浴槽周辺", "浴室天井", "窓・開口部"], item.bath_mural_place_female, "femaleBathMuralPlaceOtherCheck", "femaleBathMuralPlaceOther");
    setRadioValue("femaleBathEvent", item.bath_event_female);
    setValue("femaleBathEventDetail", item.bath_event_detail_female);
    setRadioValue("femaleBathToys", item.bath_toys_female);
    setValue("femaleBathToysDetail", item.bath_toys_detail_female);
    setValue("femaleBathNote", item.bath_note_female);

    setCheckboxGroup(
      "springTypes",
      ["単純温泉", "塩化物泉", "炭酸水素塩泉", "硫酸塩泉", "二酸化炭素泉", "含鉄泉", "酸性泉", "含よう素泉", "硫黄泉", "放射能泉"],
      item.spring_types,
      "springTypeOtherCheck",
      "springTypeOther"
    );
    if (Array.isArray(item.indications)) {
      const indications = normalizeIndications(item.indications);
      const boxes = Array.from(document.querySelectorAll('input[name="indications"]'));
      boxes.forEach((el) => {
        el.checked = indications.includes(el.value);
      });
      // チェック欄にない値だけが「その他の適応症」の自由記載になる
      const known = new Set(boxes.map((el) => el.value));
      const other = indications.filter((v) => !known.has(v));
      setValue("indicationsOther", other.join("、"));
    }
    setSpringVoteRadios({});
    setRadioValue("sourceFreeFlow", item.source_free_flow);
    setRadioValue("springDilution", item.spring_dilution);
    setRadioValue("springHeating", item.spring_heating);
    setRadioValue("springCirculation", item.spring_circulation);
    setRadioValue("springDisinfection", item.spring_disinfection);
    setValue("springUsageNote", item.spring_usage_note);
    setValue("springTemperature", item.spring_temperature);
    setValue("sourceTemperature", item.source_temperature);
    setValue("springPh", item.spring_ph);
    document.querySelectorAll('input[name="springOsmotic"]').forEach((el) => { el.checked = el.value === item.spring_osmotic; });
    {
      const natures = Array.isArray(item.spring_ph_nature) ? item.spring_ph_nature : [];
      document.querySelectorAll('input[name="springPhNature"]').forEach((el) => {
        el.checked = natures.includes(el.value);
      });
    }
    setValue("springSourceName", item.spring_source_name);
    setValue("springOpenYear", item.spring_open_year);
    setValue("springOpenYearNote", item.spring_open_year_note);
    setRadioValue("springAnalysis", item.spring_analysis);
    setDateValue("springAnalysis", item.spring_analysis_date);
    setRadioValue("legionellaTest", item.legionella_test);
    setDateValue("legionella", item.legionella_test_date);
    setRadioValue("legionellaResult", item.legionella_result);
    setCheckboxGroup(
      "springInfoSource",
      ["施設掲示", "施設公式サイト", "自治体・公的機関"],
      Array.isArray(item.spring_info_source) ? item.spring_info_source.filter((x) => x !== "温泉成分分析書") : item.spring_info_source,
      "springInfoSourceOtherCheck",
      "springInfoSourceOther"
    );
    setDateValue("springInfoCheck", item.spring_info_check_date);
    setRadioValue("childMixedBathing", item.child_mixed_bathing);
    setRadioValue("childAgeLimit", item.child_age_limit);
    setRadioValue("childGenderLimit", item.child_gender_limit);
    setValue("childBoyAgeLimit", item.child_boy_age_limit);
    setValue("childGirlAgeLimit", item.child_girl_age_limit);
    setValue("childBoyGradeLimit", item.child_boy_grade_limit);
    populateUsageNotice(item);
    refreshPhotoSection();
    setValue("childGirlGradeLimit", item.child_girl_grade_limit);
    setValue("childMixedBathingNote", item.child_mixed_bathing_note);
    setCheckboxGroup(
      "childInfoSource",
      ["施設掲示", "施設公式サイト", "自治体・公的機関"],
      item.child_info_source,
      "childInfoSourceOtherCheck",
      "childInfoSourceOther"
    );
    setDateValue("childInfoCheck", item.child_info_check_date);

    setRadioValue("maleSaunaFacility", item.sauna_facility_male);
    setRadioValue("maleSaunaFeeType", item.sauna_fee_type_male);
    if (item.sauna_facility_suspended_male) $("maleSaunaFacilitySuspended").checked = true;

    if (["不明", "屋内", "屋外", "両方設置", "なし"].includes(item.sauna_facility_location_male)) {
      setRadioValue("maleSaunaFacilityLocation", item.sauna_facility_location_male);
    } else if (item.sauna_facility_location_male) {
      setRadioValue("maleSaunaFacilityLocation", "その他");
      setValue("maleSaunaFacilityLocationOther", item.sauna_facility_location_male);
      $("maleSaunaFacilityLocationOther")?.classList.remove("hidden");
    }

    setRadioValue("maleSaunaHoursType", item.sauna_hours_type_male);
    if (item.sauna_hours_type_male === "利用時間あり") {
      $("maleSaunaHoursWrap")?.classList.remove("hidden");
    }
    setTimeValue("maleSaunaHoursWeekdayOpen", item.sauna_hours_weekday_open_male);
    setTimeValue("maleSaunaHoursWeekdayClose", item.sauna_hours_weekday_close_male);
    setTimeValue("maleSaunaHoursSaturdayOpen", item.sauna_hours_saturday_open_male);
    setTimeValue("maleSaunaHoursSaturdayClose", item.sauna_hours_saturday_close_male);
    setTimeValue("maleSaunaHoursSundayOpen", item.sauna_hours_sunday_open_male);
    setTimeValue("maleSaunaHoursSundayClose", item.sauna_hours_sunday_close_male);
    setTimeValue("maleSaunaHoursHolidayOpen", item.sauna_hours_holiday_open_male);
    setTimeValue("maleSaunaHoursHolidayClose", item.sauna_hours_holiday_close_male);
    setTimeValue("maleSaunaPauseStart", item.sauna_pause_start_male);
    setTimeValue("maleSaunaPauseEnd", item.sauna_pause_end_male);

    setCheckboxGroup(
      "maleSaunaTypes",
      ["遠赤外線サウナ", "ドライサウナ", "スチームサウナ", "ミストサウナ", "フィンランド式サウナ（ロウリュ）", "テントサウナ", "個室サウナ", "塩サウナ", "薬草サウナ"],
      item.sauna_types_male,
      "maleSaunaTypesOtherCheck",
      "maleSaunaTypesOther"
    );
    setValue("maleSaunaTempMin", item.sauna_temp_min_male);
    setValue("maleSaunaTempMax", item.sauna_temp_max_male);
    setValue("maleSaunaHumidityMin", item.sauna_humidity_min_male);
    setValue("maleSaunaHumidityMax", item.sauna_humidity_max_male);
    setValue("maleSaunaCapacityNumber", item.sauna_capacity_number_male);
    setValue("maleSaunaCapacityRange", item.sauna_capacity_range_male);
    setRadioValue("maleSaunaThermometer", item.sauna_thermometer_male);
    setRadioValue("maleSaunaClock", item.sauna_clock_male);
    setRadioValue("maleSaunaTwelveMinTimer", item.sauna_twelve_min_timer_male);
    setRadioValue("maleSaunaHourglass", item.sauna_hourglass_male);
    setRadioValue("maleSaunaTv", item.sauna_tv_male);
    setRadioValue("maleSaunaTvRemote", item.sauna_tv_remote_male);
    setRadioValue("maleSaunaEmergencyButton", item.sauna_emergency_button_male);
    setRadioValue("maleSaunaSweatTowel", item.sauna_sweat_towel_male);
    setRadioValue("maleSaunaMatBring", item.sauna_mat_bring_male);
    setRadioValue("maleSaunaStones", item.sauna_stones_male);

    setCheckboxGroup("maleSaunaStoveTypeSel", ["電気ストーブ", "薪ストーブ", "ガスストーブ", "遠赤外線ストーブ", "ハイブリッド"], splitAroma(item.sauna_stove_type_male).filter((x) => x !== "不明"), "maleSaunaStoveTypeOtherCheck", "maleSaunaStoveTypeOther");
    setRadioValue("maleSaunaStoveCountStatus", item.sauna_stove_count_status_male);
    setRadioValue("maleSaunaStoveCountStatus", item.sauna_stove_count_status_male);
    setValue("maleSaunaStoveCount", item.sauna_stove_count_male);
    if (item.sauna_stove_count_status_male === "台数あり") {
      $("maleSaunaStoveCountWrap")?.classList.remove("hidden");
    }
    if (item.sauna_stove_count_status_male === "台数あり") {
      $("maleSaunaStoveCountWrap")?.classList.remove("hidden");
    }
    setValue("maleSaunaStoveBrand", item.sauna_stove_brand_male);

    setRadioValue("maleSaunaMatRental", item.sauna_mat_rental_male);
    setCheckboxGroup(
      "maleSaunaMatType",
      ["ビート板タイプ", "ウレタンタイプ", "ジョイントマットタイプ", "タオル・布製タイプ", "木製・すのこタイプ", "樹脂・ゴム製タイプ"],
      item.sauna_mat_type_male,
      "maleSaunaMatTypeOtherCheck",
      "maleSaunaMatTypeOther"
    );
    {
      const matSplit = splitSaunaMat(item.sauna_mat_placement_male, item.sauna_mat_usage_male);
      setCheckboxGroup("maleSaunaMatPlacement", ["サウナ室内に設置", "サウナ室入口前に設置", "浴場内に設置", "浴場入口に設置"], matSplit.place, "maleSaunaMatPlacementOtherCheck", "maleSaunaMatPlacementOther");
      setCheckboxGroup("maleSaunaMatUsage", ["自由に利用可能", "持参可能", "水洗い場所あり", "消毒スプレーあり"], matSplit.usage, "maleSaunaMatUsageOtherCheck", "maleSaunaMatUsageOther");
    }
    setRadioValue("maleSaunaGoodsRental", item.sauna_goods_rental_male);
    setRadioValue("maleSaunaGoodsSale", item.sauna_goods_sale_male);

    setRadioValue("maleSaunaLoyly", item.sauna_loyly_male);
    setRadioValue("maleSaunaWhisking", item.sauna_whisking_male);
    setCheckboxGroup(
      "maleSaunaLoylyType",
      ["セルフロウリュ", "スタッフロウリュ", "オートロウリュ"],
      item.sauna_loyly_type_male,
      "maleSaunaLoylyTypeOtherCheck",
      "maleSaunaLoylyTypeOther"
    );
    setRadioValue("maleSaunaAromaLoyly", item.sauna_aroma_loyly_male);
    setCheckboxGroup("maleSaunaAromaTypeSel", AROMA_TYPES, splitAroma(item.sauna_aroma_type_male), "maleSaunaAromaTypeOtherCheck", "maleSaunaAromaTypeOther");
    setRadioValue("maleSaunaAufguss", item.sauna_aufguss_male);
    setRadioValue("maleSaunaLoylyFrequency", item.sauna_loyly_frequency_male);
    setValue("maleSaunaLoylyIntervalMinutes", item.sauna_loyly_interval_minutes_male);
    setValue("maleSaunaLoylyIntervalNote", item.sauna_loyly_interval_note_male);
    setRadioValue("maleSaunaLoylyReservation", item.sauna_loyly_reservation_male);
    setValue("maleSaunaLoylyNote", item.sauna_loyly_note_male);

    if (["不明", "押し引きタイプ", "取っ手を回すタイプ"].includes(item.sauna_door_type_male)) {
      setRadioValue("maleSaunaDoorType", item.sauna_door_type_male);
    } else if (item.sauna_door_type_male) {
      setRadioValue("maleSaunaDoorType", "その他");
      setValue("maleSaunaDoorTypeOther", item.sauna_door_type_male);
      $("maleSaunaDoorTypeOther")?.classList.remove("hidden");
    }
    setRadioValue("maleSaunaExitDirection", item.sauna_exit_direction_male);
    setRadioValue("maleSaunaLightBrightness", item.sauna_light_brightness_male);
    setValue("maleSaunaRoomNote", item.sauna_room_note_male);

    setRadioValue("maleColdBathAvailability", item.cold_bath_availability_male);
    setValue("maleColdBathCount", item.cold_bath_count_male);
    setCheckboxGroup("maleColdBathShape", ["一般的タイプ", "浅めタイプ", "深めタイプ", "壺タイプ", "1人用タイプ", "大型・プール"], item.cold_bath_shape_male, null, null);
    setRadioValue("maleColdBathLocation", Array.isArray(item.cold_bath_location_male) ? item.cold_bath_location_male[0] : item.cold_bath_location_male);
    setCheckboxGroup("maleColdBathSource", ["水道水", "地下水", "天然水", "井戸水", "不明"], item.cold_bath_source_male, "maleColdBathSourceOtherCheck", "maleColdBathSourceOther");
    setCheckboxGroup("maleColdBathCooling", ["チラー冷却", "自然冷却", "不明"], item.cold_bath_cooling_male, "maleColdBathCoolingOtherCheck", "maleColdBathCoolingOther");
    setCheckboxGroup("maleColdBathFlow", ["なし", "バイブラ", "ジェット", "不明"], item.cold_bath_flow_male, "maleColdBathFlowOtherCheck", "maleColdBathFlowOther");
    setValue("maleColdBathTempMin", item.cold_bath_temp_min_male);
    setValue("maleColdBathTempMax", item.cold_bath_temp_max_male);
    setValue("maleColdBathCapacity", item.cold_bath_capacity_male);
    setValue("maleColdBathDepth", item.cold_bath_depth_male);
    setRadioValue("maleColdShower", item.cold_shower_male);
    setRadioValue("maleColdFallingWater", item.cold_bath_falling_water_male);
    setValue("maleColdBathNote", item.cold_bath_note_male);

    setRadioValue("maleTonoiSpace", item.tonoi_space_male);
    setRadioValue("maleOutdoor", item.outdoor_male);
    setCheckboxGroup("maleOutdoorLocation", ["露天エリア", "専用外気浴スペース", "ベランダ・テラス"], item.outdoor_location_male, "maleOutdoorLocationOtherCheck", "maleOutdoorLocationOther");
    setRadioValue("maleIndoorBathing", item.indoor_bathing_male);
    setCheckboxGroup("maleIndoorLocation", ["浴場内エリア", "専用内気浴スペース"], item.indoor_location_male, "maleIndoorLocationOtherCheck", "maleIndoorLocationOther");
    setRadioValue("maleToriToiChair", item.tori_toi_chair_male);
    setValue("maleToriToiChairCount", item.tori_toi_chair_count_male);
    setRadioValue("maleReclineChair", item.recline_chair_male);
    setValue("maleReclineChairCount", item.recline_chair_count_male);
    setRadioValue("maleInfinityChair", item.infinity_chair_male);
    setValue("maleInfinityChairCount", item.infinity_chair_count_male);
    setRadioValue("maleBench", item.bench_male);
    setValue("maleBenchCount", item.bench_count_male);
    setRadioValue("maleDeckChair", item.deck_chair_male);
    setValue("maleDeckChairCount", item.deck_chair_count_male);
    setRadioValue("maleLayingSpace", item.laying_space_male);
    setCheckboxGroup("maleLayingSpaceMaterial", ["畳", "木製"], item.laying_space_material_male, "maleLayingSpaceMaterialOtherCheck", "maleLayingSpaceMaterialOther");
    setValue("maleToriToiOtherNote", item.tori_toi_other_note_male);
    setRadioValue("maleRoofRainProtection", ROOF_NORM[item.roof_rain_protection_male] || item.roof_rain_protection_male);
    setRadioValue("maleSunShade", item.sun_shade_male);
    setCheckboxGroup("maleScenery", ["山・自然", "海・湖", "街並み", "庭園", "星空"], item.scenery_male, "maleSceneryOtherCheck", "maleSceneryOther");
    setValue("maleOutdoorIndoorNote", item.outdoor_indoor_note_male);
    setRadioValue("femaleSaunaFacility", item.sauna_facility_female);
    setRadioValue("femaleSaunaFeeType", item.sauna_fee_type_female);
    if (item.sauna_facility_suspended_female) $("femaleSaunaFacilitySuspended").checked = true;

    if (["不明", "屋内", "屋外", "両方設置", "なし"].includes(item.sauna_facility_location_female)) {
      setRadioValue("femaleSaunaFacilityLocation", item.sauna_facility_location_female);
    } else if (item.sauna_facility_location_female) {
      setRadioValue("femaleSaunaFacilityLocation", "その他");
      setValue("femaleSaunaFacilityLocationOther", item.sauna_facility_location_female);
      $("femaleSaunaFacilityLocationOther")?.classList.remove("hidden");
    }

    setRadioValue("femaleSaunaHoursType", item.sauna_hours_type_female);
    if (item.sauna_hours_type_female === "利用時間あり") {
      $("femaleSaunaHoursWrap")?.classList.remove("hidden");
    }
    setTimeValue("femaleSaunaHoursWeekdayOpen", item.sauna_hours_weekday_open_female);
    setTimeValue("femaleSaunaHoursWeekdayClose", item.sauna_hours_weekday_close_female);
    setTimeValue("femaleSaunaHoursSaturdayOpen", item.sauna_hours_saturday_open_female);
    setTimeValue("femaleSaunaHoursSaturdayClose", item.sauna_hours_saturday_close_female);
    setTimeValue("femaleSaunaHoursSundayOpen", item.sauna_hours_sunday_open_female);
    setTimeValue("femaleSaunaHoursSundayClose", item.sauna_hours_sunday_close_female);
    setTimeValue("femaleSaunaHoursHolidayOpen", item.sauna_hours_holiday_open_female);
    setTimeValue("femaleSaunaHoursHolidayClose", item.sauna_hours_holiday_close_female);
    setTimeValue("femaleSaunaPauseStart", item.sauna_pause_start_female);
    setTimeValue("femaleSaunaPauseEnd", item.sauna_pause_end_female);

    setCheckboxGroup(
      "femaleSaunaTypes",
      ["遠赤外線サウナ", "ドライサウナ", "スチームサウナ", "ミストサウナ", "フィンランド式サウナ（ロウリュ）", "テントサウナ", "個室サウナ", "塩サウナ", "薬草サウナ"],
      item.sauna_types_female,
      "femaleSaunaTypesOtherCheck",
      "femaleSaunaTypesOther"
    );
    setValue("femaleSaunaTempMin", item.sauna_temp_min_female);
    setValue("femaleSaunaTempMax", item.sauna_temp_max_female);
    setValue("femaleSaunaHumidityMin", item.sauna_humidity_min_female);
    setValue("femaleSaunaHumidityMax", item.sauna_humidity_max_female);
    setValue("femaleSaunaCapacityNumber", item.sauna_capacity_number_female);
    setValue("femaleSaunaCapacityRange", item.sauna_capacity_range_female);
    setRadioValue("femaleSaunaThermometer", item.sauna_thermometer_female);
    setRadioValue("femaleSaunaClock", item.sauna_clock_female);
    setRadioValue("femaleSaunaTwelveMinTimer", item.sauna_twelve_min_timer_female);
    setRadioValue("femaleSaunaHourglass", item.sauna_hourglass_female);
    setRadioValue("femaleSaunaTv", item.sauna_tv_female);
    setRadioValue("femaleSaunaTvRemote", item.sauna_tv_remote_female);
    setRadioValue("femaleSaunaEmergencyButton", item.sauna_emergency_button_female);
    setRadioValue("femaleSaunaSweatTowel", item.sauna_sweat_towel_female);
    setRadioValue("femaleSaunaMatBring", item.sauna_mat_bring_female);
    setRadioValue("femaleSaunaStones", item.sauna_stones_female);

    setCheckboxGroup("femaleSaunaStoveTypeSel", ["電気ストーブ", "薪ストーブ", "ガスストーブ", "遠赤外線ストーブ", "ハイブリッド"], splitAroma(item.sauna_stove_type_female).filter((x) => x !== "不明"), "femaleSaunaStoveTypeOtherCheck", "femaleSaunaStoveTypeOther");
    setRadioValue("femaleSaunaStoveCountStatus", item.sauna_stove_count_status_female);
    setRadioValue("femaleSaunaStoveCountStatus", item.sauna_stove_count_status_female);
    setValue("femaleSaunaStoveCount", item.sauna_stove_count_female);
    if (item.sauna_stove_count_status_female === "台数あり") {
      $("femaleSaunaStoveCountWrap")?.classList.remove("hidden");
    }
    if (item.sauna_stove_count_status_female === "台数あり") {
      $("femaleSaunaStoveCountWrap")?.classList.remove("hidden");
    }
    setValue("femaleSaunaStoveBrand", item.sauna_stove_brand_female);

    setRadioValue("femaleSaunaMatRental", item.sauna_mat_rental_female);
    setCheckboxGroup(
      "femaleSaunaMatType",
      ["ビート板タイプ", "ウレタンタイプ", "ジョイントマットタイプ", "タオル・布製タイプ", "木製・すのこタイプ", "樹脂・ゴム製タイプ"],
      item.sauna_mat_type_female,
      "femaleSaunaMatTypeOtherCheck",
      "femaleSaunaMatTypeOther"
    );
    {
      const matSplit = splitSaunaMat(item.sauna_mat_placement_female, item.sauna_mat_usage_female);
      setCheckboxGroup("femaleSaunaMatPlacement", ["サウナ室内に設置", "サウナ室入口前に設置", "浴場内に設置", "浴場入口に設置"], matSplit.place, "femaleSaunaMatPlacementOtherCheck", "femaleSaunaMatPlacementOther");
      setCheckboxGroup("femaleSaunaMatUsage", ["自由に利用可能", "持参可能", "水洗い場所あり", "消毒スプレーあり"], matSplit.usage, "femaleSaunaMatUsageOtherCheck", "femaleSaunaMatUsageOther");
    }
    setRadioValue("femaleSaunaGoodsRental", item.sauna_goods_rental_female);
    setRadioValue("femaleSaunaGoodsSale", item.sauna_goods_sale_female);

    setRadioValue("femaleSaunaLoyly", item.sauna_loyly_female);
    setRadioValue("femaleSaunaWhisking", item.sauna_whisking_female);
    setCheckboxGroup(
      "femaleSaunaLoylyType",
      ["セルフロウリュ", "スタッフロウリュ", "オートロウリュ"],
      item.sauna_loyly_type_female,
      "femaleSaunaLoylyTypeOtherCheck",
      "femaleSaunaLoylyTypeOther"
    );
    setRadioValue("femaleSaunaAromaLoyly", item.sauna_aroma_loyly_female);
    setCheckboxGroup("femaleSaunaAromaTypeSel", AROMA_TYPES, splitAroma(item.sauna_aroma_type_female), "femaleSaunaAromaTypeOtherCheck", "femaleSaunaAromaTypeOther");
    setRadioValue("femaleSaunaAufguss", item.sauna_aufguss_female);
    setRadioValue("femaleSaunaLoylyFrequency", item.sauna_loyly_frequency_female);
    setValue("femaleSaunaLoylyIntervalMinutes", item.sauna_loyly_interval_minutes_female);
    setValue("femaleSaunaLoylyIntervalNote", item.sauna_loyly_interval_note_female);
    setRadioValue("femaleSaunaLoylyReservation", item.sauna_loyly_reservation_female);
    setValue("femaleSaunaLoylyNote", item.sauna_loyly_note_female);

    if (["不明", "押し引きタイプ", "取っ手を回すタイプ"].includes(item.sauna_door_type_female)) {
      setRadioValue("femaleSaunaDoorType", item.sauna_door_type_female);
    } else if (item.sauna_door_type_female) {
      setRadioValue("femaleSaunaDoorType", "その他");
      setValue("femaleSaunaDoorTypeOther", item.sauna_door_type_female);
      $("femaleSaunaDoorTypeOther")?.classList.remove("hidden");
    }
    setRadioValue("femaleSaunaExitDirection", item.sauna_exit_direction_female);
    setRadioValue("femaleSaunaLightBrightness", item.sauna_light_brightness_female);
    setValue("femaleSaunaRoomNote", item.sauna_room_note_female);

    setRadioValue("femaleColdBathAvailability", item.cold_bath_availability_female);
    setValue("femaleColdBathCount", item.cold_bath_count_female);
    setCheckboxGroup("femaleColdBathShape", ["一般的タイプ", "浅めタイプ", "深めタイプ", "壺タイプ", "1人用タイプ", "大型・プール"], item.cold_bath_shape_female, null, null);
    setRadioValue("femaleColdBathLocation", Array.isArray(item.cold_bath_location_female) ? item.cold_bath_location_female[0] : item.cold_bath_location_female);
    setCheckboxGroup("femaleColdBathSource", ["水道水", "地下水", "天然水", "井戸水", "不明"], item.cold_bath_source_female, "femaleColdBathSourceOtherCheck", "femaleColdBathSourceOther");
    setCheckboxGroup("femaleColdBathCooling", ["チラー冷却", "自然冷却", "不明"], item.cold_bath_cooling_female, "femaleColdBathCoolingOtherCheck", "femaleColdBathCoolingOther");
    setCheckboxGroup("femaleColdBathFlow", ["なし", "バイブラ", "ジェット", "不明"], item.cold_bath_flow_female, "femaleColdBathFlowOtherCheck", "femaleColdBathFlowOther");
    setValue("femaleColdBathTempMin", item.cold_bath_temp_min_female);
    setValue("femaleColdBathTempMax", item.cold_bath_temp_max_female);
    setValue("femaleColdBathCapacity", item.cold_bath_capacity_female);
    setValue("femaleColdBathDepth", item.cold_bath_depth_female);
    setRadioValue("femaleColdShower", item.cold_shower_female);
    setRadioValue("femaleColdFallingWater", item.cold_bath_falling_water_female);
    setValue("femaleColdBathNote", item.cold_bath_note_female);

    setRadioValue("femaleTonoiSpace", item.tonoi_space_female);
    setRadioValue("femaleOutdoor", item.outdoor_female);
    setCheckboxGroup("femaleOutdoorLocation", ["露天エリア", "専用外気浴スペース", "ベランダ・テラス"], item.outdoor_location_female, "femaleOutdoorLocationOtherCheck", "femaleOutdoorLocationOther");
    setRadioValue("femaleIndoorBathing", item.indoor_bathing_female);
    setCheckboxGroup("femaleIndoorLocation", ["浴場内エリア", "専用内気浴スペース"], item.indoor_location_female, "femaleIndoorLocationOtherCheck", "femaleIndoorLocationOther");
    setRadioValue("femaleToriToiChair", item.tori_toi_chair_female);
    setValue("femaleToriToiChairCount", item.tori_toi_chair_count_female);
    setRadioValue("femaleReclineChair", item.recline_chair_female);
    setValue("femaleReclineChairCount", item.recline_chair_count_female);
    setRadioValue("femaleInfinityChair", item.infinity_chair_female);
    setValue("femaleInfinityChairCount", item.infinity_chair_count_female);
    setRadioValue("femaleBench", item.bench_female);
    setValue("femaleBenchCount", item.bench_count_female);
    setRadioValue("femaleDeckChair", item.deck_chair_female);
    setValue("femaleDeckChairCount", item.deck_chair_count_female);
    setRadioValue("femaleLayingSpace", item.laying_space_female);
    setCheckboxGroup("femaleLayingSpaceMaterial", ["畳", "木製"], item.laying_space_material_female, "femaleLayingSpaceMaterialOtherCheck", "femaleLayingSpaceMaterialOther");
    setValue("femaleToriToiOtherNote", item.tori_toi_other_note_female);
    setRadioValue("femaleRoofRainProtection", ROOF_NORM[item.roof_rain_protection_female] || item.roof_rain_protection_female);
    setRadioValue("femaleSunShade", item.sun_shade_female);
    setCheckboxGroup("femaleScenery", ["山・自然", "海・湖", "街並み", "庭園", "星空"], item.scenery_female, "femaleSceneryOtherCheck", "femaleSceneryOther");
    setValue("femaleOutdoorIndoorNote", item.outdoor_indoor_note_female);

    setValue("maleShowerCount", item.shower_count_male);
    setCheckboxGroup("maleShowerType", ["押すタイプ", "レバータイプ", "不明"], item.shower_type_male, "maleShowerTypeOtherCheck", "maleShowerTypeOther");
    setValue("maleShowerHeadInfo", item.shower_head_info_male);
    setRadioValue("maleShowerFaucet", item.shower_faucet_male);
    setRadioValue("maleShowerBooth", item.shower_booth_male);
    setRadioValue("maleWashAreaDivider", item.wash_area_divider_male);
    setRadioValue("maleBathTrashBin", item.bath_trash_bin_male);
    setRadioValue("malePreRinseWater", item.pre_rinse_water_male);
    setValue("maleShowerNote", item.shower_note_male);

    setRadioValue("maleShampooConditioner", item.shampoo_conditioner_male);
    setRadioValue("maleBodySoap", item.body_soap_male);
    setRadioValue("maleSoap", item.soap_male);
    setRadioValue("maleFaceWash", item.face_wash_male);
    setRadioValue("maleCleansing", item.cleansing_male);
    setRadioValue("maleBasin", item.basin_male);
    setRadioValue("maleBathChair", item.bath_chair_male);
    setRadioValue("maleShowerChair", item.shower_chair_male);
    populateRentalItems("maleRentalRows", item.rental_items_male);
    setRadioValue("maleDryerStatus", item.dryer_status_male);
    setValue("maleDryerCount", /^\d+$/.test(item.dryer_count_male || "") ? item.dryer_count_male : item.dryer_count_male === "15以上" ? "15" : "");
    // 以前の「あり／なし」で保存されたデータは「有料／無料」として扱う
    setRadioValue("maleDryerFee", item.dryer_fee_male === "あり" ? "有料" : item.dryer_fee_male === "なし" ? "無料" : item.dryer_fee_male);
    setValue("maleDryerFeeSec", item.dryer_fee_seconds_male);
    setValue("maleDryerFeeYen", item.dryer_fee_yen_male);
    setValue("maleDryerBrand", item.dryer_brand_male);
    setRadioValue("maleDryerBringOwn", item.dryer_bring_own_male);
    setRadioValue("maleTissue", item.tissue_male);
    setRadioValue("maleCottonSwab", item.cotton_swab_male);
    setRadioValue("maleCosmetics", item.cosmetics_male);
    setRadioValue("maleCombBrush", item.comb_brush_male);
    setRadioValue("maleHairTie", item.hair_tie_male);
    setRadioValue("malePowderRoom", item.powder_room_male);
    setRadioValue("maleVanity", item.vanity_male);
    setRadioValue("maleWaterCooler", item.water_cooler_male);
    setRadioValue("maleFan", item.fan_male);
    setRadioValue("maleScale", item.scale_male);
    setRadioValue("maleBloodPressureMonitor", item.blood_pressure_monitor_male);
    setRadioValue("maleTrashBin", item.trash_bin_male);
    setRadioValue("maleLockerRoomChair", item.locker_room_chair_male);
    setRadioValue("maleBabyChair", item.baby_chair_male);
    setRadioValue("maleBabyBed", item.baby_bed_male);
    setValue("maleAmenityNote", item.amenity_note_male);
    setValue("femaleShowerCount", item.shower_count_female);
    setCheckboxGroup("femaleShowerType", ["押すタイプ", "レバータイプ", "不明"], item.shower_type_female, "femaleShowerTypeOtherCheck", "femaleShowerTypeOther");
    setValue("femaleShowerHeadInfo", item.shower_head_info_female);
    setRadioValue("femaleShowerFaucet", item.shower_faucet_female);
    setRadioValue("femaleShowerBooth", item.shower_booth_female);
    setRadioValue("femaleWashAreaDivider", item.wash_area_divider_female);
    setRadioValue("femaleBathTrashBin", item.bath_trash_bin_female);
    setRadioValue("femalePreRinseWater", item.pre_rinse_water_female);
    setValue("femaleShowerNote", item.shower_note_female);

    setRadioValue("femaleShampooConditioner", item.shampoo_conditioner_female);
    setRadioValue("femaleBodySoap", item.body_soap_female);
    setRadioValue("femaleSoap", item.soap_female);
    setRadioValue("femaleFaceWash", item.face_wash_female);
    setRadioValue("femaleCleansing", item.cleansing_female);
    setRadioValue("femaleBasin", item.basin_female);
    setRadioValue("femaleBathChair", item.bath_chair_female);
    setRadioValue("femaleShowerChair", item.shower_chair_female);
    populateRentalItems("femaleRentalRows", item.rental_items_female);
    setRentalMode(!rentalSetsEqual());
    setRadioValue("femaleDryerStatus", item.dryer_status_female);
    setValue("femaleDryerCount", /^\d+$/.test(item.dryer_count_female || "") ? item.dryer_count_female : item.dryer_count_female === "15以上" ? "15" : "");
    // 以前の「あり／なし」で保存されたデータは「有料／無料」として扱う
    setRadioValue("femaleDryerFee", item.dryer_fee_female === "あり" ? "有料" : item.dryer_fee_female === "なし" ? "無料" : item.dryer_fee_female);
    setValue("femaleDryerFeeSec", item.dryer_fee_seconds_female);
    setValue("femaleDryerFeeYen", item.dryer_fee_yen_female);
    setValue("femaleDryerBrand", item.dryer_brand_female);
    setRadioValue("femaleDryerBringOwn", item.dryer_bring_own_female);
    setRadioValue("femaleTissue", item.tissue_female);
    setRadioValue("femaleCottonSwab", item.cotton_swab_female);
    setRadioValue("femaleCosmetics", item.cosmetics_female);
    setRadioValue("femaleCombBrush", item.comb_brush_female);
    setRadioValue("femaleHairTie", item.hair_tie_female);
    setRadioValue("femalePowderRoom", item.powder_room_female);
    setRadioValue("femaleVanity", item.vanity_female);
    setRadioValue("femaleWaterCooler", item.water_cooler_female);
    setRadioValue("femaleFan", item.fan_female);
    setRadioValue("femaleScale", item.scale_female);
    setRadioValue("femaleBloodPressureMonitor", item.blood_pressure_monitor_female);
    setRadioValue("femaleTrashBin", item.trash_bin_female);
    setRadioValue("femaleLockerRoomChair", item.locker_room_chair_female);
    setRadioValue("femaleBabyChair", item.baby_chair_female);
    setRadioValue("femaleBabyBed", item.baby_bed_female);
    setValue("femaleAmenityNote", item.amenity_note_female);

    // 🔐 ロッカー
    setValue("maleLockerCount", item.locker_count_male);
    setCheckboxGroup(
      "maleLockerKeyType",
      ["不明", "鍵", "リストバンド", "靴箱の鍵と交換式", "有料コイン式", "コイン返却式", "IC・電子キー", "暗証番号", "ダイヤル", "施錠なし（カゴ・棚）"],
      renameLockerKeys(item.locker_key_type_male),
      "maleLockerKeyTypeOtherCheck",
      "maleLockerKeyTypeOther"
    );
    setCheckboxGroup(
      "maleLockerWristbandType",
      ["不明", "ゴム・シリコン型", "スパイラル型", "マジックテープ型", "バックル型"],
      item.locker_wristband_type_male,
      "maleLockerWristbandTypeOtherCheck",
      "maleLockerWristbandTypeOther"
    );
    setCheckboxGroup(
      "maleLockerWristbandUse",
      ["不明", "なし", "ロッカーキー", "館内決済", "入退館管理"],
      item.locker_wristband_use_male,
      "maleLockerWristbandUseOtherCheck",
      "maleLockerWristbandUseOther"
    );
    setCheckboxGroup(
      "maleLockerSize",
      ["正方形タイプ", "縦長タイプ", "通常型タイプ", "小型タイプ", "大型タイプ", "キャリーケース対応タイプ", "かごタイプ", "棚タイプ"],
      item.locker_size_male,
      "maleLockerSizeOtherCheck",
      "maleLockerSizeOther"
    );
    setRadioValue("maleLockerDivider", item.locker_divider_male);
    setRadioValue("maleLockerHanger", item.locker_hanger_male);
    setRadioValue("maleLockerSmallItemBox", item.locker_small_item_box_male);
    setRadioValue("maleLockerValuables", item.locker_valuables_male);
    setRadioValue("maleLockerRental", item.locker_rental_male);
    setRadioValue("maleLockerSuitcase", item.locker_suitcase_male);
    setValue("maleLockerNote", item.locker_note_male);

    // 👟 靴箱
    setValue("maleShoeboxCount", item.shoebox_count_male);
    setCheckboxGroup(
      "maleShoeboxType",
      ["不明", "個別靴箱", "オープン棚", "靴カゴ", "大型靴箱", "車いす・大型荷物対応スペース"],
      item.shoebox_type_male,
      "maleShoeboxTypeOtherCheck",
      "maleShoeboxTypeOther"
    );
    setCheckboxGroup(
      "maleShoeboxKeyType",
      ["不明", "鍵", "リストバンド", "コイン式", "コイン返却式", "IC・電子キー", "暗証番号", "ダイヤル", "施錠なし"],
      item.shoebox_key_type_male,
      "maleShoeboxKeyTypeOtherCheck",
      "maleShoeboxKeyTypeOther"
    );
    setRadioValue("maleShoeboxFee", item.shoebox_fee_male);
    setValue("maleShoeboxFeeYen", item.shoebox_fee_yen_male);
    setValue("maleShoeboxNote", item.shoebox_note_male);
    setValue("femaleLockerCount", item.locker_count_female);
    setCheckboxGroup(
      "femaleLockerKeyType",
      ["不明", "鍵", "リストバンド", "靴箱の鍵と交換式", "有料コイン式", "コイン返却式", "IC・電子キー", "暗証番号", "ダイヤル", "施錠なし（カゴ・棚）"],
      renameLockerKeys(item.locker_key_type_female),
      "femaleLockerKeyTypeOtherCheck",
      "femaleLockerKeyTypeOther"
    );
    setCheckboxGroup(
      "femaleLockerWristbandType",
      ["不明", "ゴム・シリコン型", "スパイラル型", "マジックテープ型", "バックル型"],
      item.locker_wristband_type_female,
      "femaleLockerWristbandTypeOtherCheck",
      "femaleLockerWristbandTypeOther"
    );
    setCheckboxGroup(
      "femaleLockerWristbandUse",
      ["不明", "なし", "ロッカーキー", "館内決済", "入退館管理"],
      item.locker_wristband_use_female,
      "femaleLockerWristbandUseOtherCheck",
      "femaleLockerWristbandUseOther"
    );
    setCheckboxGroup(
      "femaleLockerSize",
      ["正方形タイプ", "縦長タイプ", "通常型タイプ", "小型タイプ", "大型タイプ", "キャリーケース対応タイプ", "かごタイプ", "棚タイプ"],
      item.locker_size_female,
      "femaleLockerSizeOtherCheck",
      "femaleLockerSizeOther"
    );
    setRadioValue("femaleLockerDivider", item.locker_divider_female);
    setRadioValue("femaleLockerHanger", item.locker_hanger_female);
    setRadioValue("femaleLockerSmallItemBox", item.locker_small_item_box_female);
    setRadioValue("femaleLockerValuables", item.locker_valuables_female);
    setRadioValue("femaleLockerRental", item.locker_rental_female);
    setRadioValue("femaleLockerSuitcase", item.locker_suitcase_female);
    setValue("femaleLockerNote", item.locker_note_female);

    // 👟 靴箱
    setValue("femaleShoeboxCount", item.shoebox_count_female);
    setCheckboxGroup(
      "femaleShoeboxType",
      ["不明", "個別靴箱", "オープン棚", "靴カゴ", "大型靴箱", "車いす・大型荷物対応スペース"],
      item.shoebox_type_female,
      "femaleShoeboxTypeOtherCheck",
      "femaleShoeboxTypeOther"
    );
    setCheckboxGroup(
      "femaleShoeboxKeyType",
      ["不明", "鍵", "リストバンド", "コイン式", "コイン返却式", "IC・電子キー", "暗証番号", "ダイヤル", "施錠なし"],
      item.shoebox_key_type_female,
      "femaleShoeboxKeyTypeOtherCheck",
      "femaleShoeboxKeyTypeOther"
    );
    setRadioValue("femaleShoeboxFee", item.shoebox_fee_female);
    setValue("femaleShoeboxFeeYen", item.shoebox_fee_yen_female);
    setValue("femaleShoeboxNote", item.shoebox_note_female);

    // 🚻 トイレ・バリアフリー
    setRadioValue("toiletLocationLobby", item.toilet_location_lobby);
    setRadioValue("toiletMensChangingRoom", item.toilet_mens_changing_room);
    setRadioValue("toiletWomensChangingRoom", item.toilet_womens_changing_room);
    setValue("toiletLocationOther", item.toilet_location_other);
    setCheckboxGroup(
      "toiletTypes",
      ["不明", "洋式トイレ", "和式トイレ", "小便器"],
      item.toilet_types,
      "toiletTypesOtherCheck",
      "toiletTypesOther"
    );
    setRadioValue("toiletAccessible", item.toilet_accessible);
    setRadioValue("toiletWheelchair", item.toilet_wheelchair);
    setRadioValue("toiletOstomate", item.toilet_ostomate);
    setRadioValue("toiletDiaperTable", item.toilet_diaper_table);
    setRadioValue("toiletBabyChairInToilet", item.toilet_baby_chair_in_toilet);
    setRadioValue("toiletSlope", item.toilet_slope);
    setRadioValue("toiletElevator", item.toilet_elevator);
    setValue("toiletBarrierFreeNote", item.toilet_barrier_free_note);

    // 🍴 お食事処
    setRadioValue("restaurantStatus", item.restaurant_status);
    setCheckboxGroup(
      "restaurantTypes",
      ["お食事処・レストラン", "食堂", "居酒屋", "カフェ", "軽食・売店", "ドリンクコーナー", "フードコート", "不明", "なし"],
      (item.restaurant_types || []).filter((v) => v !== "なし"),
      "restaurantTypesOtherCheck",
      "restaurantTypesOther"
    );
    setValue("restaurantFeature", item.restaurant_feature);
    setRadioValue("restaurantHoursType", item.restaurant_hours_type);
    populateHoursRangeRows("restaurantAdditionalHoursRows", item.restaurant_additional_hours, { withLastEntry: true, withDays: true, lastLabel: "ラストオーダー" });
    if (item.restaurant_hours_type === "営業時間あり") {
      $("restaurantHoursWrap")?.classList.remove("hidden");
    }
    setTimeValue("restaurantOpenTime", item.restaurant_open_time);
    setTimeValue("restaurantCloseTime", item.restaurant_close_time);
    setTimeValue("restaurantLastOrder", item.restaurant_last_order);
    setCheckboxGroup(
      "restaurantPayment",
      ["現金", "クレジットカード", "電子マネー", "QRコード決済", "食券制", "リストバンド決済"],
      item.restaurant_payment,
      "restaurantPaymentOtherCheck",
      "restaurantPaymentOther"
    );
    setCheckboxGroup(
      "restaurantOtherInfo",
      ["アルコール提供あり", "テイクアウト可能", "子ども向けメニューあり", "ベジタリアン対応", "座席あり", "個室・座敷あり"],
      item.restaurant_other_info,
      "restaurantOtherInfoOtherCheck",
      "restaurantOtherInfoOther"
    );
    setValue("restaurantNote", item.restaurant_note);

    // 🛋 休憩スペース
    setRadioValue("restSpaceStatus", item.rest_space_status);
    setCheckboxGroup(
      "restSpaceType",
      ["リクライニングチェア", "休憩ラウンジ", "畳・座敷", "仮眠スペース", "ソファスペース", "リラックスルーム", "ワークスペース", "テレビ付き", "雑誌・本あり", "おもちゃあり", "不明", "なし"],
      item.rest_space_type,
      "restSpaceTypeOtherCheck",
      "restSpaceTypeOther"
    );
    setRadioValue("restSpaceCondition", item.rest_space_condition === "男女共用" ? "条件なし" : item.rest_space_condition);
    setRadioValue("restSpaceFeeType", item.rest_space_fee_type);
    if (item.rest_space_fee_type === "その他") {
      $("restSpaceFeeTypeOtherText")?.classList.remove("hidden");
    }
    if (item.rest_space_fee_type === "別料金") {
      $("restSpaceFeeAmountWrap")?.classList.remove("hidden");
    }
    setValue("restSpaceFeeAmount", item.rest_space_fee_amount);
    const restHoursType = REST_HOURS_NORM[item.rest_space_hours_type] || item.rest_space_hours_type;
    setRadioValue("restSpaceHoursType", restHoursType);
    if (restHoursType === "営業時間あり") {
      $("restSpaceHoursWrap")?.classList.remove("hidden");
    }
    populateHoursRangeRows("restSpaceHoursRows", restSpaceHoursList(item), { withDays: true });
    setTimeValue("restSpacePauseStart", item.rest_space_pause_start);
    setTimeValue("restSpacePauseEnd", item.rest_space_pause_end);
    setRadioValue("afterBathServiceStatus", item.afterbath_service_status);
    setValue("afterBathServiceContent", item.afterbath_service_content);
    setTimeValue("afterBathServiceStart", item.afterbath_service_start);
    setTimeValue("afterBathServiceEnd", item.afterbath_service_end);
    setValue("afterBathServiceNote", item.afterbath_service_note);
    setRadioValue("restSpacePerPersonType", item.rest_space_per_person_type);
    if (item.rest_space_per_person_type === "時間指定") {
      $("restSpacePerPersonWrap")?.classList.remove("hidden");
    }
    setValue("restSpacePerPersonMinutes", item.rest_space_per_person_minutes);
    setValue("restSpaceNote", item.rest_space_note);

    // 💆‍♀️ マッサージ・リラクゼーション
    setRadioValue("massageStatus", item.massage_status);
    setCheckboxGroup(
      "massageTypes",
      ["マッサージ", "ボディケア・もみほぐし", "フットケア・足つぼ", "アカスリ", "ヘッドスパ", "エステ・美容", "整体・ストレッチ", "リラクゼーションサロン", "不明", "なし"],
      item.massage_types,
      "massageTypesOtherCheck",
      "massageTypesOther"
    );
    const massageFeeRows = $("massageFeeRows");
    if (massageFeeRows) {
      massageFeeRows.innerHTML = "";
      if (Array.isArray(item.massage_menu_fees) && item.massage_menu_fees.length) {
        item.massage_menu_fees.forEach((f) =>
          addFeeRow3("massageFeeRows", f.name || "", f.minutes ?? "", f.price ?? "", { focus: false })
        );
      }
    }
    setRadioValue("massageHoursType", item.massage_hours_type);
    if (item.massage_hours_type === "営業時間あり") {
      $("massageHoursWrap")?.classList.remove("hidden");
    }
    setTimeValue("massageHoursOpen", item.massage_hours_open);
    setTimeValue("massageHoursClose", item.massage_hours_close);
    setTimeValue("massagePauseStart", item.massage_pause_start);
    setTimeValue("massagePauseEnd", item.massage_pause_end);
    populateHoursRangeRows("massageAdditionalHoursRows", item.massage_additional_hours, { withDays: true });
    setRadioValue("massageChairStatus", item.massage_chair_status);
    setTimeValue("massageChairPauseStart", item.massage_chair_pause_start);
    setTimeValue("massageChairPauseEnd", item.massage_chair_pause_end);
    setValue("massageChairCount", item.massage_chair_count);
    setChairSpecial("massageChairMinutes", item.massage_chair_minutes);
    setChairSpecial("massageChairPrice", item.massage_chair_price);
    setValue("massageNote", item.massage_note);

    // 💬 レンタル・コワーキングスペース
    setRadioValue("rentalSpaceStatus", item.rental_space_status);
    setTimeValue("rentalSpacePauseStart", item.rental_space_pause_start);
    setTimeValue("rentalSpacePauseEnd", item.rental_space_pause_end);
    setTimeValue("coworkingPauseStart", item.coworking_pause_start);
    setTimeValue("coworkingPauseEnd", item.coworking_pause_end);
    setRadioValue("coworkingSpaceStatus", item.coworking_space_status);
    setCheckboxGroup(
      "coworkingFeatures",
      ["デスク・作業スペースあり", "Wi-Fiあり", "電源あり", "モニターあり", "通話可能", "個人ブースあり"],
      item.coworking_features,
      "coworkingFeaturesOtherCheck",
      "coworkingFeaturesOther"
    );
    setValue("coworkingNote", item.coworking_note);

    // 🥤 自動販売機
    setRadioValue("vendingMachineStatus", item.vending_machine_status);
    setCheckboxGroup(
      "vendingMachineTypes",
      ["ペットボトル飲料", "ビン飲料", "アイス", "軽食"],
      item.vending_machine_types,
      "vendingMachineTypesOtherCheck",
      "vendingMachineTypesOther"
    );
    setCheckboxGroup(
      "vendingMachineLocation",
      ["更衣室内", "休憩施設内", "ロビー", "屋外"],
      item.vending_machine_location,
      "vendingMachineLocationOtherCheck",
      "vendingMachineLocationOther"
    );
    setRadioValue("recycleBoxStatus", item.recycle_box_status);
    setValue("vendingMachineNote", item.vending_machine_note);

    // 🛍 売店コーナー
    setRadioValue("shopStatus", item.shop_status);
    setCheckboxGroup(
      "shopItems",
      ["入浴用品", "サウナ用品", "衣類・館内着", "履き物", "タオル・バスタオル", "化粧品・スキンケア用品", "軽食・お菓子", "お弁当・食品", "飲料", "アイス・スイーツ", "地元の食材", "お土産・特産品", "雑貨・グッズ", "その他の日用品"],
      item.shop_items,
      "shopItemsOtherCheck",
      "shopItemsOther"
    );
    setRadioValue("shopHoursType", item.shop_hours_type);
    if (item.shop_hours_type === "利用時間あり") {
      $("shopHoursWrap")?.classList.remove("hidden");
    }
    setTimeValue("shopHoursOpen", item.shop_hours_open);
    setTimeValue("shopHoursClose", item.shop_hours_close);
    populateHoursRangeRows("shopAdditionalHoursRows", item.shop_additional_hours, { withLastEntry: true, withDays: true, lastLabel: "ラストオーダー" });
    setRadioValue("convenienceStoreStatus", item.convenience_store_status);
    setRadioValue("convenienceStoreHoursType", item.convenience_store_hours_type);
    if (item.convenience_store_hours_type === "営業時間あり") {
      $("convenienceStoreHoursWrap")?.classList.remove("hidden");
    }
    populateHoursRangeRows("convenienceStoreHoursRows", item.convenience_store_hours, { withDays: true });
    setCheckboxGroup(
      "shopPayment",
      ["現金", "クレジットカード", "電子マネー", "QRコード決済", "リストバンド決済"],
      item.shop_payment,
      "shopPaymentOtherCheck",
      "shopPaymentOther"
    );
    setValue("shopNote", item.shop_note);

    // その他の各種施設
    setRadioValue("accommodationStatus", item.accommodation_status);
    populateFacilityExtras(item);
    setRadioValue("poolFacilityStatus", item.pool_facility_status);
    setRadioValue("poolWaterTemp", item.pool_water_temp);
    setRadioValue("poolLocation", item.pool_location);
    setRadioValue("poolSwimType", item.pool_swim_type);
    setRadioValue("poolFloatUse", item.pool_float_use);
    setRadioValue("poolFloatRental", item.pool_float_rental);
    setRadioValue("poolHandrail", item.pool_handrail);
    setTimeValue("poolPauseStart", item.pool_pause_start);
    setTimeValue("poolPauseEnd", item.pool_pause_end);
    setRadioValue("gameCornerStatus", item.game_corner_status);
    setRadioValue("kidsCornerStatus", item.kids_corner_status);
    setRadioValue("tableTennisStatus", item.table_tennis_status);
    setRadioValue("outdoorFacilityStatus", item.outdoor_facility_status);
    setRadioValue("footBathStatus", item.foot_bath_status);
    setRadioValue("ganbanyokuStatus", item.ganbanyoku_status);
    setRadioValue("trainingRoomStatus", item.training_room_status);
    setRadioValue("coinLaundryStatus", item.coin_laundry_status);
    setRadioValue("beautySalonStatus", item.beauty_salon_status);
    setRadioValue("springTakeawayStatus", item.spring_takeaway_status);
    setRadioValue("springDrinkingStatus", item.spring_drinking_status);
    setValue("springDrinkingNote", item.spring_drinking_note);
    setRadioValue("blackVinegarStatus", item.black_vinegar_status);
    setRadioValue("onsenTamagoStatus", item.onsen_tamago_status);
    setRadioValue("wifiFacility", item.wifi_facility);
    if (item.wifi_facility === "有料") {
      $("wifiFeeWrap")?.classList.remove("hidden");
    }
    setValue("wifiFeeMinutes", item.wifi_fee_minutes);
    setValue("wifiFeePrice", item.wifi_fee_price);
    setRadioValue("chargingSpot", item.charging_spot);
    if (item.charging_spot === "有料") {
      $("chargingFeeWrap")?.classList.remove("hidden");
    }
    setValue("chargingFeeMinutes", item.charging_fee_minutes);
    setValue("chargingFeePrice", item.charging_fee_price);
    setRadioValue("aedFacilityStatus", item.aed_facility_status);
    setRadioValue("firstAidRoomStatus", item.first_aid_room_status);
    setValue("otherFacilityNote", item.other_facility_note);

    // 🅿️ 駐車場・駐輪場
    setRadioValue("parkingStatus", item.parking_status);
    setValue("parkingCapacity", item.parking_capacity);
    setRadioValue("parkingFeeType", item.parking_fee_type);
    if (item.parking_fee_type === "有料") {
      $("parkingFeeAmountWrap")?.classList.remove("hidden");
    }
    setValue("parkingFeeAmount", item.parking_fee_amount);
    if (Array.isArray(item.parking_conditions)) {
      const knownConditions = ["施設利用者無料", "サービス券あり", "駐車券タイプ", "ナンバー読み取りタイプ", "特になし"];
      document.querySelectorAll('input[name="parkingConditions"]').forEach((el) => {
        el.checked = item.parking_conditions.includes(el.value);
      });
      const freeHoursEntry = item.parking_conditions.find((v) => /^\d+(時間|分間)無料$/.test(v));
      if (freeHoursEntry) {
        $("parkingFreeHoursCheck").checked = true;
        $("parkingFreeHoursWrap")?.classList.remove("hidden");
        const num = Number(freeHoursEntry.match(/^\d+/)[0]);
        setValue("parkingFreeHours", /時間無料$/.test(freeHoursEntry) ? num * 60 : num);
      }
      const otherConditions = item.parking_conditions.filter(
        (v) => !knownConditions.includes(v) && !/^\d+(時間|分間)無料$/.test(v)
      );
      if (otherConditions.length) {
        $("parkingConditionsOtherCheck").checked = true;
        $("parkingConditionsOther")?.classList.remove("hidden");
        setValue("parkingConditionsOther", otherConditions.join("、"));
      }
    }
    setCheckboxGroup(
      "parkingTypes",
      ["平面駐車場", "立体駐車場", "地下駐車場", "提携駐車場", "施設共用駐車場"],
      item.parking_types,
      "parkingTypesOtherCheck",
      "parkingTypesOther"
    );
    setCheckboxGroup(
      "parkingAccessible",
      ["車椅子対応駐車スペース", "大型車駐車スペース", "バス駐車スペース", "特になし"],
      item.parking_accessible,
      "parkingAccessibleOtherCheck",
      "parkingAccessibleOther"
    );
    setRadioValue("parkingTemporary", item.parking_temporary);
    setRadioValue("motorcycleParking", item.motorcycle_parking);
    setRadioValue("bicycleParking", item.bicycle_parking);
    setValue("parkingNote", item.parking_note);

    // 📢 お知らせ・イベント情報
    setValue("noticeInfo", item.notice_info);
    setValue("eventInfo", item.event_info);
    setValue("bathDayEventInfo", item.bath_day_event_info);
    setValue("bathDayPointDay", item.bath_day_point_day != null ? item.bath_day_point_day : 26);
    setValue("bathDayPointMult", item.bath_day_point_mult);

    // ⭐️ ユーザー情報
    setDateValue("lastVisitDate", item.last_visit_date);
    setDateValue("lastInfoCheckDate", item.last_info_check_date);
    setCheckboxGroup(
      "userInfoSource",
      ["公式サイト", "温泉情報サイト", "自治体公式サイト"],
      item.user_info_source,
      "userInfoSourceOtherCheck",
      "userInfoSourceOther"
    );

    // 📍 位置情報・メモ

    setValue("lat", item.lat);
    setValue("lng", item.lng);
    setValue("googleMapsUrl", item.google_maps_url);
    setValue("note", item.note);

    // 男女の浴場情報等が完全に一致していれば共通モード、異なっていれば男女別モードにする
    if ($("genderCommonModeToggle")) {
      $("genderCommonModeToggle").checked = detectGenderCommonModeFromData();
    }
    applyGenderCommonModeUI();
    updateConditionalGroups();
    setShoeboxMode(!shoeboxFieldsEqual());
    clearFormErrors();
  }

  // ---------------------------------------------------------
  // LocalStorage
  // ---------------------------------------------------------

  function getLocalData() {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return [];

      const data = JSON.parse(raw);
      return Array.isArray(data) ? data : [];
    } catch (error) {
      console.error("LocalStorage読込エラー:", error);
      return [];
    }
  }

  function saveLocalData(list) {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(list));
  }

  function addLocalData(item) {
    const list = getLocalData();

    item.id =
      item.id ||
      `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    list.unshift(item);
    saveLocalData(list);

    return item;
  }

  // ---------------------------------------------------------
  // Supabase
  // ---------------------------------------------------------

  async function loadSupabaseData() {
    if (!supabaseClient) return null;

    const { data, error } = await supabaseClient
      .from(TABLE_NAME)
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Supabase読込エラー:", error);
      throw error;
    }

    return Array.isArray(data) ? data : [];
  }

  // Supabaseの現行スキーマに実在する列だけを一覧化しておき、
  // 過去バージョンのローカルデータ等に含まれる廃止済みの項目名を
  // 送信時に自動で取り除けるようにする。
  // あいうえお順の並べ替え用：よみがな（name_kana）があればそれを、なければ名前を使う。カタカナはひらがなに揃える
  function kanaSortKey(o) {
    const t = String((o && (o.name_kana || o.name)) || "").trim();
    return t.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[\s　・]/g, "");
  }
  function compareKana(x, y) {
    return kanaSortKey(x).localeCompare(kanaSortKey(y), "ja");
  }

  const KNOWN_COLUMNS = new Set([
    "private_bath_fees", "private_bath_duration", "private_bath_count", "private_bath_capacity_status", "private_bath_capacity", "private_bath_reservation", "private_bath_reservation_methods", "private_bath_cold_bath", "private_bath_sauna", "private_bath_relax_space",
    "private_bath_types", "private_bath_shower_type", "private_bath_faucet", "private_bath_trash", "private_bath_handrail",
    "private_bath_amenities", "private_bath_toilet", "private_bath_note",
    "is_24_hours",
    "temp_closed_detail",
    "weekday_hours_overrides",
    "overnight_open_time", "overnight_close_time", "overnight_last_entry", "overnight_days", "overnight_additional_hours",
    "morning_bath_open_time", "morning_bath_close_time", "morning_bath_last_entry", "morning_bath_days", "morning_bath_additional_hours",
    "other_hours_label", "other_hours_open_time", "other_hours_close_time", "other_hours_last_entry", "other_hours_days", "other_hours_additional_hours",
    "closed_nth_weeks", "closed_nth_weekday", "closed_monthly_dates",
    "closed_irregular", "closed_calendar_based", "closed_obon_status", "closed_obon_short", "closed_newyear_short", "closed_obon_start", "closed_obon_end", "closed_newyear_status", "closed_newyear_start", "closed_newyear_end", "training_room_status", "closed_holiday_rule", "closed_day_pattern_note",
    "access_method", "note_images", "accommodation_status", "accommodation_rooms", "accommodation_checkin_start", "accommodation_checkin_end", "accommodation_checkout", "accommodation_note", "address", "aed_facility_status", 
    "amenity_note_female", "amenity_note_male", "area", "baby_bed_female", 
    "baby_bed_male", "baby_chair_female", "baby_chair_male", "basin_female", "basin_male", 
    "bath_anteroom_female", "bath_drinking_water_female", "bath_mural_female", "bath_mural_type_female", "bath_mural_motif_female", "bath_mural_place_female", "bath_anteroom_male", "bath_drinking_water_male", "bath_mural_male", "bath_mural_type_male", "bath_mural_motif_male", "bath_mural_place_male", "bath_chair_female", "bath_chair_male", 
    "bath_event_detail_female", "bath_event_detail_male", "bath_event_female", "bath_event_male", 
    "bath_fees", "ticket_fees", "disability_fees", "disability_fee_note", "member_benefits", "special_coupons", "discount_supplementary_note", "bath_function_female", "bath_function_male", "bath_handrail_female", 
    "bath_handrail_male", "bath_location_female", "bath_location_male", "bath_note_female", "black_vinegar_status", 
    "bath_note_male", "bath_shape_female", "bath_shape_male", "bath_mural_type_male", "bath_mural_motif_male", "bath_mural_place_male", "bath_mural_type_female", "bath_mural_motif_female", "bath_mural_place_female", "bath_toys_detail_female", 
    "bath_toys_detail_male", "bath_toys_female", "bath_toys_male", "bath_trash_bin_female", 
    "bath_trash_bin_male", "bench_count_female", "bench_count_male", "bench_female", "bench_male", 
    "bicycle_parking", "blood_pressure_monitor_female", "blood_pressure_monitor_male", 
    "body_soap_female", "body_soap_male", "business_type", "charging_fee_minutes", 
    "charging_fee_price", "charging_spot", "child_age_limit", "child_boy_age_limit", 
    "child_gender_limit", "child_girl_age_limit", "child_info_check_date", "child_info_source",
    "child_boy_grade_limit", "child_girl_grade_limit", "usage_notice", "usage_age_limit", "usage_notice_note", 
    "child_mixed_bathing", "child_mixed_bathing_note", "cleansing_female", "cleansing_male", 
    "close_time", "closed_days", "closed_days_note", "coin_laundry_status", "beauty_salon_status", 
    "cold_bath_availability_female", "cold_bath_availability_male", "cold_bath_capacity_female", 
    "cold_bath_capacity_male", "cold_bath_cooling_female", "cold_bath_cooling_male", 
    "cold_bath_count_female", "cold_bath_count_male", "cold_bath_depth_female", 
    "cold_bath_depth_male", "cold_bath_flow_female", "cold_bath_flow_male", 
    "cold_bath_location_female", "cold_bath_location_male", "cold_bath_note_female", 
    "cold_bath_note_male", "cold_bath_shape_female", "cold_bath_shape_male", 
    "cold_bath_source_female", "cold_bath_source_male", "cold_bath_temp_max_female", 
    "cold_bath_temp_max_male", "cold_bath_temp_min_female", "cold_bath_temp_min_male", 
    "cold_shower_female", "cold_shower_male", "cosmetics_female", "cosmetics_male", "comb_brush_female", "comb_brush_male", 
    "cotton_swab_female", "cotton_swab_male", "coworking_features", "coworking_note", 
    "coworking_space_status", "created_at", "deck_chair_count_female", "deck_chair_count_male", 
    "deck_chair_female", "deck_chair_male", "dryer_brand_female", "dryer_brand_male", 
    "dryer_bring_own_female", "dryer_bring_own_male", "dryer_count_female", "dryer_count_male", 
    "dryer_fee_female", "dryer_fee_male", "dryer_status_female", "dryer_status_male", "event_info", "bath_day_event_info", "bath_day_point_day", "bath_day_point_mult", 
    "face_wash_female", "face_wash_male", "facebook", "fan_female", "fan_male", 
    "first_aid_room_status", "foot_bath_status", "game_corner_status", "ganbanyoku_status", 
    "google_maps_url", "hair_tie_female", "hair_tie_male", "hours_note", "id", "indications", 
    "indoor_bathing_female", "indoor_bathing_male", "indoor_location_female", 
    "indoor_location_male", "infinity_chair_count_female", "infinity_chair_count_male", 
    "infinity_chair_female", "infinity_chair_male", "instagram", "is_closed", "is_temp_closed", 
    "kids_corner_status", "last_entry", "last_info_check_date", "last_visit_date", "lat", 
    "laying_space_female", "laying_space_male", "laying_space_material_female", 
    "laying_space_material_male", "legionella_result", "legionella_test", "legionella_test_date", 
    "lng", "locker_count_female", "locker_count_male", "locker_divider_female", 
    "locker_divider_male", "locker_hanger_female", "locker_hanger_male", "locker_key_type_female", 
    "locker_key_type_male", "locker_note_female", "locker_note_male", "locker_rental_female", 
    "locker_rental_male", "locker_room_chair_female", "locker_room_chair_male", 
    "locker_size_female", "locker_size_male", "locker_small_item_box_female", 
    "locker_small_item_box_male", "locker_suitcase_female", "locker_suitcase_male", 
    "locker_valuables_female", "locker_valuables_male", "locker_wristband_type_female", 
    "locker_wristband_type_male", "locker_wristband_use_female", "locker_wristband_use_male", 
    "restaurant_facility_name", "restaurant_phone", "restaurant_extra_facilities", "shop_facility_name", "shop_phone", "shop_extra_facilities", "massage_facility_name", "massage_phone", "massage_extra_facilities", "pool_facility_name", "pool_phone", "pool_extra_facilities", "accommodation_facility_name", "accommodation_phone", "accommodation_extra_facilities",
    "massage_chair_count", "massage_chair_minutes", "massage_chair_price", "massage_chair_status", 
    "massage_hours_close", "massage_hours_open", "massage_hours_type", "massage_additional_hours", "massage_menu_fees", 
    "massage_note", "massage_status", "massage_types", "membership_card", "motorcycle_parking", 
    "my_impression", "name", "name_kana", "nearest_station", "note", "notice_info", "onsen_tamago_status", 
    "open_time", "other_facility_note", "other_fees", "outdoor_facility_status", "outdoor_female", 
    "outdoor_indoor_note_female", "outdoor_indoor_note_male", "outdoor_location_female", 
    "outdoor_location_male", "outdoor_male", "parking_accessible", "parking_capacity", 
    "parking_conditions", "parking_fee_amount", "parking_fee_type", "parking_note", 
    "parking_status", "parking_temporary", "parking_types", "payment", "phone", "point_card", "spring_type", "source_type", 
    "pool_facility_status", "powder_room_female", "powder_room_male", "pre_rinse_water_female", 
    "pre_rinse_water_male", "prefecture", "price_note", "private_bath_capacity_female", 
    "private_bath_capacity_male", "private_bath_capacity_status_female", 
    "private_bath_capacity_status_male", "private_bath_duration_female", 
    "private_bath_duration_male", "private_bath_note_female", "private_bath_note_male", 
    "purchase_method", "recline_chair_count_female", "recline_chair_count_male", 
    "recline_chair_female", "recline_chair_male", "recycle_box_status", "rental_items_female", 
    "rental_items_male", "rental_space_status", "rest_space_condition", "rest_space_fee_amount", "rest_space_hours", 
    "rest_space_fee_type", "rest_space_hours_close", "rest_space_hours_open", 
    "rest_space_hours_type", "rest_space_note", "rest_space_per_person_minutes", 
    "rest_space_per_person_type", "rest_space_status", "rest_space_type", "restaurant_close_time", 
    "restaurant_feature", "restaurant_hours_type", "restaurant_additional_hours", "restaurant_last_order", "restaurant_note", 
    "restaurant_open_time", "restaurant_other_info", "restaurant_payment", "restaurant_status", 
    "restaurant_types", "roof_rain_protection_female", "roof_rain_protection_male", 
    "sauna_aroma_loyly_female", "sauna_aroma_loyly_male", "sauna_aroma_type_female", 
    "sauna_aroma_type_male", "sauna_aufguss_female", "sauna_aufguss_male", 
    "sauna_capacity_number_female", "sauna_capacity_number_male", "sauna_capacity_range_female", 
    "sauna_capacity_range_male", "sauna_clock_female", "sauna_clock_male", 
    "sauna_door_type_female", "sauna_door_type_male", "sauna_sweat_towel_female", "sauna_sweat_towel_male", "sauna_mat_bring_female", "sauna_mat_bring_male", "sauna_emergency_button_female", 
    "sauna_emergency_button_male", "sauna_exit_direction_female", "sauna_exit_direction_male", 
    "sauna_facility_female", "sauna_fee_type_male", "sauna_fee_type_female", "sauna_facility_location_female", "sauna_facility_location_male", 
    "sauna_facility_male", "sauna_facility_suspended_female", "sauna_facility_suspended_male", 
    "sauna_goods_rental_female", "sauna_goods_rental_male", "sauna_goods_sale_female", 
    "sauna_goods_sale_male", "sauna_hourglass_female", "sauna_hourglass_male", 
    "sauna_hours_holiday_close_female", "sauna_hours_holiday_close_male", 
    "sauna_hours_holiday_open_female", "sauna_hours_holiday_open_male", 
    "sauna_hours_saturday_close_female", "sauna_hours_saturday_close_male", 
    "sauna_hours_saturday_open_female", "sauna_hours_saturday_open_male", 
    "sauna_hours_sunday_close_female", "sauna_hours_sunday_close_male", 
    "sauna_hours_sunday_open_female", "sauna_hours_sunday_open_male", "sauna_hours_type_female", 
    "sauna_hours_type_male", "sauna_hours_weekday_close_female", "sauna_hours_weekday_close_male", 
    "sauna_hours_weekday_open_female", "sauna_hours_weekday_open_male", 
    "sauna_humidity_max_female", "sauna_humidity_max_male", "sauna_humidity_min_female", 
    "sauna_humidity_min_male", "sauna_light_brightness_female", "sauna_light_brightness_male", 
    "sauna_loyly_female", "sauna_whisking_female", "sauna_whisking_male", "sauna_loyly_frequency_female", "sauna_loyly_frequency_male", 
    "sauna_loyly_interval_minutes_female", "sauna_loyly_interval_minutes_male", 
    "sauna_loyly_interval_note_female", "sauna_loyly_interval_note_male", "sauna_loyly_male", 
    "sauna_loyly_note_female", "sauna_loyly_note_male", "sauna_loyly_reservation_female", 
    "sauna_loyly_reservation_male", "sauna_loyly_type_female", "sauna_loyly_type_male", 
    "sauna_mat_usage_female", "sauna_mat_usage_male", "sauna_mat_placement_female", "sauna_mat_placement_male", "sauna_mat_rental_female", 
    "sauna_mat_rental_male", "sauna_mat_type_female", "sauna_mat_type_male", 
    "sauna_room_note_female", "sauna_room_note_male", "sauna_stones_female", "sauna_stones_male", 
    "sauna_stove_brand_female", "sauna_stove_brand_male", "sauna_stove_count_female", 
    "sauna_stove_count_male", "sauna_stove_count_status_female", "sauna_stove_count_status_male", 
    "sauna_stove_type_female", "sauna_stove_type_male", "sauna_temp_max_female", 
    "sauna_temp_max_male", "sauna_temp_min_female", "sauna_temp_min_male", 
    "sauna_thermometer_female", "sauna_thermometer_male", "sauna_tv_female", "sauna_tv_male", 
    "sauna_tv_remote_female", "sauna_tv_remote_male", "sauna_twelve_min_timer_female", 
    "sauna_twelve_min_timer_male", "sauna_types_female", "sauna_types_male", "scale_female", 
    "scale_male", "scenery_female", "scenery_male", "shampoo_conditioner_female", 
    "shampoo_conditioner_male", "shoebox_count_female", "shoebox_count_male", "shoebox_fee_female", "shoebox_fee_yen_female", 
    "shoebox_fee_male", "shoebox_fee_yen_male", "shoebox_key_type_female", "shoebox_key_type_male", "shoebox_note_female", 
    "shoebox_note_male", "shoebox_type_female", "shoebox_type_male", "shop_hours_close", "shop_additional_hours", "convenience_store_status", "convenience_store_hours_type", "convenience_store_hours", 
    "shop_hours_open", "shop_hours_type", "shop_items", "shop_note", "shop_payment", "shop_status", 
    "shower_booth_female", "shower_booth_male", "shower_chair_female", "shower_chair_male", 
    "shower_count_female", "shower_count_male", "shower_faucet_female", "shower_faucet_male", 
    "shower_head_info_female", "shower_head_info_male", "shower_note_female", "shower_note_male", 
    "shower_type_female", "shower_type_male", "soap_female", "soap_male", "source_free_flow", 
    "source_temperature", "spring_analysis", "spring_analysis_date", "spring_circulation", 
    "spring_color", "spring_dilution", "spring_disinfection", "spring_heating", 
    "spring_info_check_date", "spring_info_source", "spring_open_year", "spring_open_year_note", 
    "spring_ph", "spring_smell", "spring_source_name", "spring_takeaway_status", "spring_drinking_status", "spring_drinking_note", 
    "spring_temperature", "spring_osmotic", "spring_texture", "spring_types", "spring_usage_note", 
    "sun_shade_female", "sun_shade_male", "tissue_female", "tissue_male", "toilet_accessible", 
    "toilet_baby_chair_in_toilet", "toilet_barrier_free_note", "toilet_diaper_table", 
    "toilet_elevator", "toilet_location_lobby", "toilet_location_other", 
    "toilet_mens_changing_room", "toilet_ostomate", "toilet_slope", "toilet_types", 
    "toilet_wheelchair", "toilet_womens_changing_room", "toiletry_shelf_female", 
    "toiletry_shelf_male", "tori_toi_chair_count_female", "tori_toi_chair_count_male", 
    "tori_toi_chair_female", "tori_toi_chair_male", "tori_toi_other_note_female", 
    "tori_toi_other_note_male", "trash_bin_female", "trash_bin_male", "twitter", "updated_at", 
    "usage", "user_info_source", "vanity_female", "vanity_male", "vending_machine_location", 
    "vending_machine_note", "vending_machine_status", "vending_machine_types", 
    "wash_area_divider_female", "wash_area_divider_male", "water_cooler_female", 
    "water_cooler_male", "website", "wifi_facility", "wifi_fee_minutes", "wifi_fee_price", 
    "wristband_payment",
    "money_changer_status", "point_card_rewards", "point_card_earn", "membership_perks", "membership_terms_url", "membership_terms_note", "bonus_point_days", "membership_fee_type", "membership_fee_types", "membership_fee_amounts", "membership_fee_amount", "membership_fee_other", "money_changer_place", "dryer_fee_seconds_male", "dryer_fee_yen_male", "dryer_fee_seconds_female", "dryer_fee_yen_female",
    "tonoi_space_male", "tonoi_space_female",
    "pool_water_temp", "pool_location", "pool_swim_type", "pool_float_use", "pool_float_rental", "pool_handrail",
    "spring_ph_nature", "pause_start_time", "pause_end_time",
    "sauna_pause_start_male", "sauna_pause_end_male", "sauna_pause_start_female", "sauna_pause_end_female",
    "rest_space_pause_start", "rest_space_pause_end", "massage_pause_start", "massage_pause_end",
    "massage_chair_pause_start", "massage_chair_pause_end", "rental_space_pause_start", "rental_space_pause_end", "coworking_pause_start", "coworking_pause_end",
    "pool_pause_start", "pool_pause_end",
    "afterbath_service_status", "afterbath_service_content", "afterbath_service_start", "afterbath_service_end", "afterbath_service_note",
    "weekday_hours_enabled", "overnight_hours_enabled", "morning_bath_enabled", "other_hours_enabled",
    "cold_bath_falling_water_male", "cold_bath_falling_water_female", "table_tennis_status"
  ]);

  // 配列（複数選択）として保存すべき列。過去バージョンのローカルデータ等で
  // 単純な文字列のまま入っている場合、そのままでは型エラーになるため
  // 送信前に配列へ変換する。
  const ARRAY_COLUMNS = new Set([
    "private_bath_shower_type", "private_bath_reservation_methods",
    "purchase_method",
    "overnight_days", "morning_bath_days", "other_hours_days",
    "bath_function_female", "bath_function_male", "bath_location_female", "bath_location_male", 
    "bath_shape_female", "bath_shape_male", "bath_mural_type_male", "bath_mural_motif_male", "bath_mural_place_male", "bath_mural_type_female", "bath_mural_motif_female", "bath_mural_place_female", "child_info_source", "closed_days", 
    "cold_bath_cooling_female", "cold_bath_cooling_male", "cold_bath_flow_female", 
    "cold_bath_flow_male", "cold_bath_location_female", "cold_bath_location_male", 
    "cold_bath_shape_female", "cold_bath_shape_male", "cold_bath_source_female", 
    "cold_bath_source_male", "coworking_features", "indications", "indoor_location_female", 
    "indoor_location_male", "laying_space_material_female", "laying_space_material_male", 
    "locker_key_type_female", "locker_key_type_male", "locker_size_female", "locker_size_male", 
    "locker_wristband_type_female", "locker_wristband_type_male", "locker_wristband_use_female", 
    "locker_wristband_use_male", "massage_types", "outdoor_location_female", 
    "outdoor_location_male", "parking_accessible", "parking_conditions", "parking_types", 
    "payment", "rest_space_type", "restaurant_other_info", "restaurant_payment", 
    "restaurant_types", "sauna_loyly_type_female", "sauna_loyly_type_male", 
    "sauna_mat_usage_female", "sauna_mat_usage_male", "sauna_mat_placement_female", "sauna_mat_placement_male", "sauna_mat_type_female", 
    "sauna_mat_type_male", "sauna_types_female", "sauna_types_male", "scenery_female", 
    "scenery_male", "shoebox_key_type_female", "shoebox_key_type_male", "shoebox_type_female", 
    "shoebox_type_male", "shop_items", "shop_payment", "shower_type_female", "shower_type_male", 
    "spring_color", "spring_info_source", "spring_smell", "spring_texture", "spring_types", 
    "toilet_types", "usage", "user_info_source", "vending_machine_location", 
    "vending_machine_types"
  ]);

  function filterKnownColumns(payload) {
    const filtered = {};
    Object.keys(payload).forEach((key) => {
      if (!KNOWN_COLUMNS.has(key)) return;

      let value = payload[key];

      if (ARRAY_COLUMNS.has(key) && value != null && !Array.isArray(value)) {
        // 昔の自由記述形式（文字列）を、配列形式に変換して保存する
        value = String(value).trim() ? [String(value).trim()] : [];
      }

      filtered[key] = value;
    });
    return filtered;
  }

  async function insertSupabaseData(item) {
    if (!supabaseClient) return null;

    // Supabase側に存在しない id / updated_at の扱いを避けるため、
    // まずフォーム由来の項目だけを送ります。
    const payload = filterKnownColumns(item);
    delete payload.id;

    const { data, error } = await supabaseClient
      .from(TABLE_NAME)
      .insert([payload])
      .select()
      .single();

    if (error) {
      console.error("Supabase保存エラー:", error);
      throw error;
    }

    return data;
  }

  async function updateSupabaseData(id, item) {
    if (!supabaseClient) return null;

    const payload = filterKnownColumns(item);
    delete payload.id;

    const { data, error } = await supabaseClient
      .from(TABLE_NAME)
      .update(payload)
      .eq("id", id)
      .select()
      .single();

    if (error) {
      console.error("Supabase更新エラー:", error);
      throw error;
    }

    return data;
  }

  async function deleteSupabaseData(id) {
    if (!supabaseClient) return;

    const { error } = await supabaseClient
      .from(TABLE_NAME)
      .delete()
      .eq("id", id);

    if (error) {
      console.error("Supabase削除エラー:", error);
      throw error;
    }
  }

  function updateLocalData(id, item) {
    const list = getLocalData();
    const index = list.findIndex((entry) => String(entry.id) === String(id));

    if (index === -1) return null;

    const updated = { ...item, id };
    list[index] = updated;
    saveLocalData(list);

    return updated;
  }

  function deleteLocalData(id) {
    const list = getLocalData();
    const filtered = list.filter((entry) => String(entry.id) !== String(id));
    saveLocalData(filtered);
  }

  // ---------------------------------------------------------
  // 一覧表示
  // ---------------------------------------------------------

  // ---------------------------------------------------------
  // 絞り込み検索
  // ---------------------------------------------------------

  window.__activeFacetFilters = null;
  let filterPriceSliderTouched = false;
  const FILTER_SAUNA_RANGE = { min: 40, max: 130 };
  const FILTER_COLD_RANGE = { min: 0, max: 30 };
  // 絞り込み：温度の範囲が重なる施設（男性・女性のどちらかが範囲に入れば該当）
  function tempOverlaps(item, kind, sel) {
    const lo = sel.lo, hi = sel.hi;
    return ["male", "female"].some((g) => {
      let mn = item[`${kind}_temp_min_${g}`], mx = item[`${kind}_temp_max_${g}`];
      mn = mn == null || mn === "" ? null : Number(mn); mx = mx == null || mx === "" ? null : Number(mx);
      if (mn == null && mx == null) return false;
      if (mn == null) mn = mx;
      if (mx == null) mx = mn;
      return (lo == null || mx >= lo) && (hi == null || mn <= hi);
    });
  }

  function getMinBathFeeAmount(item) {
    if (!Array.isArray(item.bath_fees) || !item.bath_fees.length) return null;
    const adult = item.bath_fees.find((f) => f.category && f.category.includes("大人"));
    if (adult && adult.amount != null) return adult.amount;
    const amounts = item.bath_fees.map((f) => f.amount).filter((a) => a != null);
    return amounts.length ? Math.min(...amounts) : null;
  }

  function getAdultBathFeeAmount(item) {
    if (!Array.isArray(item.bath_fees) || !item.bath_fees.length) return null;
    const adult = item.bath_fees.find((f) => f.category && f.category.includes("大人"));
    return adult && adult.amount != null ? adult.amount : null;
  }

  const FACILITY_CATEGORY_MATCHERS = {
    "日帰り入浴可": (item) => Array.isArray(item.usage) && item.usage.includes("日帰り入浴可"),
    "露天風呂": (item) =>
      [item.bath_shape_male, item.bath_shape_female].some(
        (arr) => Array.isArray(arr) && arr.includes("露天風呂・半露天風呂")
      ),
    "朝風呂": (item) => Boolean(item.morning_bath_open_time || item.morning_bath_close_time),
    "家族風呂": (item) =>
      [item.bath_shape_male, item.bath_shape_female].some(
        (arr) => Array.isArray(arr) && arr.includes("家族風呂")
      ),
    "サウナ": (item) =>
      item.sauna_facility_male === "あり" || item.sauna_facility_female === "あり",
    "ロウリュ": (item) =>
      item.sauna_loyly_male === "あり" || item.sauna_loyly_female === "あり",
    "水風呂": (item) =>
      item.cold_bath_availability_male === "あり" ||
      item.cold_bath_availability_female === "あり",
    "外気浴": (item) =>
      item.outdoor_male === "あり" || item.outdoor_female === "あり",
    "お食事処": (item) => item.restaurant_status === "あり",
    "リラクゼーション": (item) => item.massage_status === "あり",
    "休憩スペース": (item) => item.rest_space_status === "あり",
    "売店コーナー": (item) => item.shop_status === "あり",
    "コインランドリー": (item) => item.coin_laundry_status === "あり",
    "レンタルスペース": (item) => item.rental_space_status === "あり"
  };

  function passesKidsAgeFilter(item, age) {
    if (age == null || age === "") return true;
    if (item.child_mixed_bathing !== "あり") return false;
    if (item.child_age_limit === "なし") return true;
    // 「小学N年生まで」は、N年生の子が入れる年齢（N+6歳）までとして扱う
    const gradeAges = [item.child_boy_grade_limit, item.child_girl_grade_limit]
      .filter((v) => v != null)
      .map((g) => Number(g) + 6);
    const limits = [item.child_boy_age_limit, item.child_girl_age_limit, ...gradeAges].filter(
      (v) => v != null
    );
    if (!limits.length) return true;
    return limits.some((limit) => Number(limit) >= Number(age));
  }

  function itemMatchesFacetFilters(item) {
    const filters = window.__activeFacetFilters;
    if (!filters) return true;

    // 検索エリア（都道府県・市区町村）
    if (filters.prefectures && filters.prefectures.length) {
      if (!filters.prefectures.includes(item.prefecture)) return false;

      const cities = filters.cities && filters.cities[item.prefecture];
      if (cities && cities.length && !cities.includes(item.area)) return false;
    }

    // 施設業態
    if (filters.businessTypes && filters.businessTypes.length) {
      if (!filters.businessTypes.includes(item.business_type)) return false;
    }

    // 施設分類（選んだものすべてに合致する施設だけ表示）
    if (filters.categories && filters.categories.length) {
      const allMatch = filters.categories.every((cat) => {
        const matcher = FACILITY_CATEGORY_MATCHERS[cat];
        return matcher ? matcher(item) : true;
      });
      if (!allMatch) return false;
    }

    // 現在営業中のみ
    if (filters.openNow) {
      const status = getOpenStatus(item);
      if (!status || status.className !== "status-open") return false;
    }

    // 料金
    if (filters.priceMode === "max") {
      const fee = getMinBathFeeAmount(item);
      if (fee == null || fee > filters.priceMax) return false;
    } else if (filters.priceMode === "min2000") {
      const fee = getMinBathFeeAmount(item);
      if (fee == null || fee < 2000) return false;
    }

    // 家族連れ検索
    if (filters.kidsOk) {
      if (Array.isArray(item.usage) && item.usage.includes("会員制")) return false;
    }
    if (filters.kidsMixedBathing && item.child_mixed_bathing !== "あり") return false;
    if (!passesKidsAgeFilter(item, filters.kidsAge)) return false;

    // アメニティ検索（男湯・女湯のどちらかにあればOK／選んだものはすべて満たすこと）
    if (filters.amenities && filters.amenities.length) {
      const both = (fn) => ["male", "female"].some((g) => fn(g));
      const rentalOf = (g) => (Array.isArray(item[`rental_items_${g}`]) ? item[`rental_items_${g}`] : []).filter((s) => String(s).includes("タオル"));
      const hasPrice = (s) => /[（(]\s*[1-9][\d,，]*\s*円/.test(String(s));
      const amenityMatchers = {
        "シャンプーとリンス両方あり": () => both((g) => item[`shampoo_conditioner_${g}`] === "両方別々に設置"),
        "シャンプーのみあり": () => both((g) => item[`shampoo_conditioner_${g}`] === "シャンプーのみ"),
        "リンスインシャンプーあり": () => both((g) => item[`shampoo_conditioner_${g}`] === "リンスインシャンプー"),
        "ボディソープあり": () => both((g) => item[`body_soap_${g}`] === "あり"),
        "ドライヤーあり": () => both((g) => item[`dryer_status_${g}`] === "あり"),
        // 料金の記載がない（または0円の）タオルのレンタル品＝無料などの貸し出し
        "タオル貸し出しあり": () => both((g) => rentalOf(g).some((s) => !hasPrice(s))),
        // 料金つきのタオルのレンタル品
        "レンタルタオルあり": () => both((g) => rentalOf(g).some(hasPrice))
      };
      if (!filters.amenities.every((key) => (amenityMatchers[key] ? amenityMatchers[key]() : true))) return false;
    }

    // サウナ検索（サウナ室内の温度・水風呂の温度）
    if (filters.saunaTemp && !tempOverlaps(item, "sauna", filters.saunaTemp)) return false;
    if (filters.coldTemp && !tempOverlaps(item, "cold_bath", filters.coldTemp)) return false;

    // 駐車場検索
    if (filters.parking && filters.parking.length) {
      const parkingMatchers = {
        "駐車場あり": (i) => i.parking_status === "あり",
        "無料駐車場": (i) => i.parking_fee_type === "無料",
        "施設利用者無料": (i) =>
          Array.isArray(i.parking_conditions) && i.parking_conditions.includes("施設利用者無料"),
        "サービス券あり": (i) =>
          Array.isArray(i.parking_conditions) && i.parking_conditions.includes("サービス券あり"),
        "大型車駐車場あり": (i) =>
          Array.isArray(i.parking_accessible) && i.parking_accessible.includes("大型車駐車スペース"),
        "車椅子対応駐車スペース": (i) =>
          Array.isArray(i.parking_accessible) && i.parking_accessible.includes("車椅子対応駐車スペース")
      };
      const allMatch = filters.parking.every((key) =>
        parkingMatchers[key] ? parkingMatchers[key](item) : true
      );
      if (!allMatch) return false;
    }

    return true;
  }

  function buildCityFilterGroups() {
    // 古いフラットなコンテナは常に空にしておく（レイアウト変更前の名残）
    const legacyContainer = $("filterCityContainer");
    if (legacyContainer) legacyContainer.innerHTML = "";

    // 各地方区分のスロットをいったんクリア
    document.querySelectorAll(".filter-city-slot").forEach((slot) => {
      slot.innerHTML = "";
    });

    const checkedPrefBoxes = Array.from(
      document.querySelectorAll(".filter-prefecture:checked")
    );

    checkedPrefBoxes.forEach((prefBox) => {
      const pref = prefBox.value;
      const areas = Array.from(
        new Set(
          (window.__onsenData || [])
            .filter((item) => item.prefecture === pref && item.area)
            .map((item) => item.area)
        )
      );

      const rawCityOrder = window.MUNICIPALITIES_BY_PREFECTURE?.[pref] || [];
      const cityOrder = rawCityOrder.map((name) => name.replace(/^.+?郡/, ""));
      areas.sort((a, b) => {
        const ai = cityOrder.indexOf(a);
        const bi = cityOrder.indexOf(b);
        if (ai === -1 && bi === -1) return a.localeCompare(b, "ja");
        if (ai === -1) return 1;
        if (bi === -1) return -1;
        return ai - bi;
      });

      if (!areas.length) return;

      const regionFieldset = prefBox.closest(".filter-region");
      const slot = regionFieldset ? regionFieldset.querySelector(".filter-city-slot") : null;
      if (!slot) return;

      const group = document.createElement("div");
      group.className = "filter-city-group";
      group.dataset.prefecture = pref;

      const title = document.createElement("p");
      title.className = "field-title";
      title.textContent = `${pref}の市区町村（すべて・または選択）`;
      group.appendChild(title);

      const checksWrap = document.createElement("div");
      checksWrap.className = "checks closed-badges";
      areas.forEach((area) => {
        const label = document.createElement("label");
        label.innerHTML = `<input type="checkbox" class="filter-city" data-prefecture="${escapeHtml(pref)}" value="${escapeHtml(area)}">${escapeHtml(area)}`;
        checksWrap.appendChild(label);
      });
      group.appendChild(checksWrap);
      slot.appendChild(group);
    });
    // 複数の都道府県を選んだ時は、ピンク→黄色→黄緑→水色→薄紫の繰り返しで色分けする
    document.querySelectorAll(".filter-city-group").forEach((g, i) => {
      g.className = g.className.replace(/\bfcg-\d\b/g, "").trim() + ` fcg-${i % 5}`;
    });
  }

  function collectFacetFilters() {
    const prefectures = Array.from(
      document.querySelectorAll(".filter-prefecture:checked")
    ).map((el) => el.value);

    const cities = {};
    document.querySelectorAll(".filter-city:checked").forEach((el) => {
      const pref = el.dataset.prefecture;
      if (!cities[pref]) cities[pref] = [];
      cities[pref].push(el.value);
    });

    const businessTypes = Array.from(
      document.querySelectorAll(".filter-business-type:checked")
    ).map((el) => el.value);

    const categories = Array.from(
      document.querySelectorAll(".filter-category:checked")
    ).map((el) => el.value);

    const openNow = checkedBool("filterOpenNow");

    const priceRadio = radioValue("filterPrice");
    let priceMode = "all";
    let priceMax = null;
    if (filterPriceSliderTouched) {
      priceMode = "max";
      priceMax = Number(value("filterPriceSlider"));
    } else if (priceRadio === "2000円以上") {
      priceMode = "min2000";
    } else if (priceRadio && priceRadio !== "すべて") {
      priceMode = "max";
      priceMax = Number(priceRadio.replace(/[^0-9]/g, ""));
    } else if (priceRadio === "すべて") {
      priceMode = "all";
    }

    const parking = Array.from(
      document.querySelectorAll(".filter-parking:checked")
    ).map((el) => el.value);

    const kidsAgeValue = value("filterKidsAge");
    const rangeOf = (id, min, max) => {
      const w = document.querySelector(`.dual-range[data-range="${id}"]`);
      if (!w) return null;
      const lo = Number(w.querySelector(".dual-lo").value), hi = Number(w.querySelector(".dual-hi").value);
      if (lo <= min && hi >= max) return null;
      return { lo: lo > min ? lo : null, hi: hi < max ? hi : null };
    };

    const filters = {
      prefectures,
      cities,
      businessTypes,
      categories,
      openNow,
      priceMode,
      priceMax,
      kidsOk: checkedBool("filterKidsOk"),
      kidsMixedBathing: checkedBool("filterKidsMixedBathing"),
      kidsAge: kidsAgeValue === "" ? null : Number(kidsAgeValue),
      amenities: Array.from(document.querySelectorAll(".filter-amenity:checked")).map((el) => el.value),
      saunaTemp: rangeOf("fsauna", FILTER_SAUNA_RANGE.min, FILTER_SAUNA_RANGE.max),
      coldTemp: rangeOf("fcold", FILTER_COLD_RANGE.min, FILTER_COLD_RANGE.max),
      parking
    };

    const isEmpty =
      !filters.prefectures.length &&
      !filters.businessTypes.length &&
      !filters.categories.length &&
      !filters.openNow &&
      filters.priceMode === "all" &&
      !filters.kidsOk &&
      !filters.kidsMixedBathing &&
      filters.kidsAge == null &&
      !filters.amenities.length &&
      !filters.saunaTemp &&
      !filters.coldTemp &&
      !filters.parking.length;

    return isEmpty ? null : filters;
  }

  function resetFilterForm() {
    filterPriceSliderTouched = false;
    document.querySelectorAll(".filter-prefecture").forEach((el) => (el.checked = false));
    document.querySelectorAll(".filter-city").forEach((el) => (el.checked = false));
    $("filterCityContainer").innerHTML = "";
    document.querySelectorAll(".filter-city-slot").forEach((slot) => (slot.innerHTML = ""));
    document.querySelectorAll(".filter-business-type").forEach((el) => (el.checked = false));
    document.querySelectorAll(".filter-category").forEach((el) => (el.checked = false));
    if ($("filterCategoryAll")) $("filterCategoryAll").checked = false;
    document.querySelectorAll('input[name="filterPrice"]').forEach((el, i) => {
      el.checked = i === 0;
    });
    if ($("filterPriceSlider")) $("filterPriceSlider").value = 2000;
    if ($("filterPriceSliderValue")) $("filterPriceSliderValue").textContent = "2,000";
    if ($("filterKidsOk")) $("filterKidsOk").checked = false;
    if ($("filterKidsMixedBathing")) $("filterKidsMixedBathing").checked = false;
    if ($("filterKidsAge")) $("filterKidsAge").value = "";
    if ($("filterOpenNow")) $("filterOpenNow").checked = false;
    document.querySelectorAll('.dual-range[data-range="fsauna"], .dual-range[data-range="fcold"]').forEach((w) => {
      const r = w.dataset.range === "fsauna" ? FILTER_SAUNA_RANGE : FILTER_COLD_RANGE;
      w.querySelector(".dual-lo").value = r.min; w.querySelector(".dual-hi").value = r.max;
      w.dispatchEvent(new Event("filtersync"));
    });
    document.querySelectorAll(".filter-amenity").forEach((el) => (el.checked = false));
    document.querySelectorAll(".filter-parking").forEach((el) => (el.checked = false));
    if ($("filterParkingAll")) $("filterParkingAll").checked = false;
  }

  function getFilteredSortedList(list) {
    const search = value("search").toLowerCase();

    const filtered = list.filter((item) => {
      if (!itemMatchesFacetFilters(item)) return false;
      if (!search) return true;

      const text = [
        item.name,
        item.prefecture,
        item.area,
        item.address,
        item.business_type,
        Array.isArray(item.spring_types) ? item.spring_types.join(" ") : ""
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

      return text.includes(search);
    });

    const userLoc = window.__userLocation;
    const sortMode = $("sortModeSelect")?.value || "distance";

    if (sortMode === "distance" && userLoc) {
      filtered.sort((a, b) => {
        const aHas = a.lat != null && a.lng != null;
        const bHas = b.lat != null && b.lng != null;
        if (aHas && bHas) {
          return (
            distanceKm(userLoc.lat, userLoc.lng, Number(a.lat), Number(a.lng)) -
            distanceKm(userLoc.lat, userLoc.lng, Number(b.lat), Number(b.lng))
          );
        }
        if (aHas) return -1;
        if (bHas) return 1;
        return 0;
      });
    } else if (sortMode === "distanceDesc" && userLoc) {
      filtered.sort((a, b) => {
        const aHas = a.lat != null && a.lng != null;
        const bHas = b.lat != null && b.lng != null;
        if (aHas && bHas) {
          return (
            distanceKm(userLoc.lat, userLoc.lng, Number(b.lat), Number(b.lng)) -
            distanceKm(userLoc.lat, userLoc.lng, Number(a.lat), Number(a.lng))
          );
        }
        if (aHas) return -1;
        if (bHas) return 1;
        return 0;
      });
    } else if (sortMode === "priceAsc") {
      filtered.sort((a, b) => {
        const aPrice = getAdultBathFeeAmount(a);
        const bPrice = getAdultBathFeeAmount(b);
        if (aPrice == null && bPrice == null) return 0;
        if (aPrice == null) return 1;
        if (bPrice == null) return -1;
        return aPrice - bPrice;
      });
    } else if (sortMode === "ratingDesc") {
      filtered.sort((a, b) => {
        const aRating = window.__ratingSummary?.[a.id]?.average ?? -1;
        const bRating = window.__ratingSummary?.[b.id]?.average ?? -1;
        return bRating - aRating;
      });
    } else if (sortMode === "nameAsc") {
      filtered.sort((a, b) => (a.name || "").localeCompare(b.name || "", "ja"));
    } else if (sortMode === "newest") {
      filtered.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    } else if (sortMode === "updated") {
      filtered.sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));
    }

    return filtered;
  }

  const CATEGORY_TAG_EMOJIS = {
    "日帰り入浴可": "♨️",
    "露天風呂": "♨️",
    "朝風呂": "☀️",
    "家族風呂": "👨‍👩‍👦",
    "サウナ": "🧖‍♀️",
    "ロウリュ": "🔥",
    "水風呂": "💧",
    "外気浴": "🌿",
    "お食事処": "🍴",
    "売店コーナー": "🛍",
    "リラクゼーション": "💆‍♀️",
    "休憩スペース": "🛋",
    "コインランドリー": "🧺",
    "レンタルスペース": "👩🏻‍💻"
  };

  function buildOutlineStyle(outlineColors) {
    return outlineColors.length
      ? `box-shadow:0 5px 18px #3a271610${outlineColors
          .map((color, i) => `,0 0 0 ${3 * (i + 1)}px ${color}`)
          .join("")}`
      : "box-shadow:0 5px 18px #3a271610";
  }

  function getUsageBadgesAndOutline(item) {
    const outlineColors = [];
    const badges = [];

    if (item.is_closed) {
      outlineColors.push("#1a1a1a");
      badges.push({ cls: "card-corner-badge-closed", label: "🚫 閉鎖済み" });
    } else if (item.is_temp_closed) {
      outlineColors.push("#d64545");
      badges.push({ cls: "card-corner-badge-temp-closed", label: "⚠️ 臨時休業中" });
    }

    if (Array.isArray(item.usage)) {
      if (item.usage.includes("宿泊者のみ")) {
        outlineColors.push("#7c5cbf");
        badges.push({ cls: "card-corner-badge-guest", label: "🛌 宿泊者限定" });
      }
      if (item.usage.includes("男性専用")) {
        outlineColors.push("#3b6fd6");
        badges.push({ cls: "card-corner-badge-male", label: "🚹 男性専用" });
      }
      if (item.usage.includes("女性専用")) {
        outlineColors.push("#e0629c");
        badges.push({ cls: "card-corner-badge-female", label: "🚺 女性専用" });
      }
      if (item.usage.includes("会員制")) {
        outlineColors.push("#e8c300");
        badges.push({ cls: "card-corner-badge-member", label: "👤 会員制" });
      }
      if (item.usage.includes("要予約")) {
        outlineColors.push("#e0761f");
        badges.push({ cls: "card-corner-badge-reservation", label: "📅 要予約" });
      }
    }

    const outlineStyle = buildOutlineStyle(outlineColors);

    const badgesHtml = badges.length
      ? `<div class="card-corner-badges">${badges
          .map((b) => `<span class="card-corner-badge ${b.cls}">${b.label}</span>`)
          .join("")}</div>`
      : "";

    return { outlineStyle, outlineColors, badgesHtml };
  }

  const LIST_PAGE_SIZE = 50;
  let listDisplayLimit = LIST_PAGE_SIZE;
  let lastListFilterSignature = null;
  let lastRenderCardsList = null;

  function renderCards(list) {
    const cards = $("cards");
    const count = $("count");

    if (!cards) return;

    lastRenderCardsList = list;

    const search = value("search").toLowerCase();
    const filtered = getFilteredSortedList(list);
    const userLoc = window.__userLocation;

    // 検索・絞り込み・並び順が変わったら表示件数を50件にリセットする
    const filterSignature = JSON.stringify({
      search,
      filters: window.__activeFacetFilters || null,
      sort: value("sortModeSelect")
    });
    if (filterSignature !== lastListFilterSignature) {
      listDisplayLimit = LIST_PAGE_SIZE;
      lastListFilterSignature = filterSignature;
    }

    if (count) {
      count.textContent = `${filtered.length}件`;
    }

    const filterActive = window.__activeFacetFilters != null;
    const statusEl = $("status");
    if (statusEl) {
      statusEl.innerHTML = `現在 ${filtered.length}件の施設を表示中です （<span class="filter-mark ${filterActive ? "on" : "off"}">🔎 絞り込み検索　${filterActive ? "起動中" : "解除中"}</span>）`;
      statusEl.className = "status ok";
    }

    if (!filtered.length) {
      cards.innerHTML = `
        <div class="status">
          ${
            search
              ? "検索条件に一致する温泉はありません。"
              : "まだ温泉が登録されていません。"
          }
        </div>
      `;
      const showMoreButton = $("showMoreButton");
      showMoreButton?.classList.add("hidden");
      return;
    }

    // マップで確認中の施設があれば、一覧の先頭に移動する
    let pinnedBannerHtml = "";
    if (highlightedFacilityId) {
      const pinnedIndex = filtered.findIndex((it) => String(it.id) === String(highlightedFacilityId));
      if (pinnedIndex > -1) {
        const [pinnedItem] = filtered.splice(pinnedIndex, 1);
        filtered.unshift(pinnedItem);
        pinnedBannerHtml = `<div class="pinned-banner"><span>📍 現在マップ上で確認している施設</span><button type="button" id="clearHighlightButton" class="pinned-banner-close" aria-label="解除する">✕</button></div>`;
      }
    }

    const visibleFiltered = filtered.slice(0, listDisplayLimit);

    cards.innerHTML =
      pinnedBannerHtml +
      visibleFiltered
        .map((item) => {
        const address = item.address || "";

        const distanceText =
          userLoc && item.lat != null && item.lng != null
            ? `${distanceKm(userLoc.lat, userLoc.lng, Number(item.lat), Number(item.lng)).toFixed(1)}km`
            : "";

        const status = getOpenStatus(item);

        const hoursText = item.is_24_hours
          ? "24時間営業"
          : item.open_time || item.close_time
          ? `${ft(item.open_time) || "?"} 〜 ${ft(item.close_time) || "?"}`
          : "";

        const closedDaysText = getClosedDayTags(item).join("・");

        const morningBathHoursText =
          item.morning_bath_open_time || item.morning_bath_close_time
            ? `${ft(item.morning_bath_open_time) || "?"} 〜 ${ft(item.morning_bath_close_time) || "?"}`
            : "";

        const categoryTags = Object.keys(CATEGORY_TAG_EMOJIS).filter((cat) => {
          const matcher = FACILITY_CATEGORY_MATCHERS[cat];
          return matcher ? matcher(item) : false;
        });

        const { outlineColors, badgesHtml } = getUsageBadgesAndOutline(item);
        const isPinnedCard = String(item.id) === String(highlightedFacilityId);
        const outlineStyle = buildOutlineStyle(isPinnedCard ? [...outlineColors, "#875020"] : outlineColors);

        return `
          <article class="card${isPinnedCard ? " pinned-highlight" : ""}" data-id="${escapeHtml(item.id ?? "")}" tabindex="0" role="button" aria-label="${escapeHtml(item.name || "名称未設定")}の詳細を見る" style="${outlineStyle}">
            ${badgesHtml}
            <div class="card-head">
              <h3>${escapeHtml(item.name || "名称未設定")}</h3>
            </div>

            ${address ? `<p class="card-place">📍 ${escapeHtml(address)}</p>` : ""}

            ${distanceText ? `<p class="card-distance">現在地から　${escapeHtml(distanceText)}</p>` : ""}
            ${(() => {
              const summary = window.__ratingSummary?.[item.id];
              if (!summary || !summary.count) return "";
              return `<p class="card-rating"><span class="card-rating-score">⭐️ ${summary.average.toFixed(1)}</span>　${summary.count}件の評価</p>`;
            })()}

            <div class="card-badges">
              ${item.business_type ? renderBusinessTypeBadge(item.business_type) : ""}
              ${status ? `<span class="status-badge ${status.className}">${escapeHtml(status.label)}</span>` : ""}
            </div>

            ${hoursText ? `<p>🕒 営業時間：${escapeHtml(hoursText)}</p>` : ""}
            ${morningBathHoursText ? `<p>☀️ 朝風呂：${escapeHtml(morningBathHoursText)}</p>` : ""}
            ${closedDaysText ? `<p>🗓 定休日：${escapeHtml(closedDaysText)}</p>` : ""}
            ${item.is_temp_closed && item.temp_closed_detail ? `<p class="card-temp-closed-detail">${escapeHtml(item.temp_closed_detail)}</p>` : ""}
            ${(() => {
              if (!Array.isArray(item.bath_fees) || !item.bath_fees.length) return "";
              const parts = item.bath_fees
                .filter((f) => f.category && f.amount != null && f.amount !== "")
                .map((f) => `${f.category} ${f.amount}円`);
              return parts.length
                ? `<p class="card-price">💰 料金：${escapeHtml(parts.join("　"))}</p>`
                : "";
            })()}

            ${
              categoryTags.length
                ? `<div class="card-category-tags">${categoryTags
                    .map((cat) => `<span class="badge">${CATEGORY_TAG_EMOJIS[cat]} ${escapeHtml(cat)}</span>`)
                    .join("")}</div>`
                : ""
            }

            ${(() => {
              const cardLinks = [
                item.website ? { label: "公式サイト", url: item.website } : null,
                item.instagram ? { label: "Instagram", url: item.instagram } : null,
                item.twitter ? { label: "X（旧Twitter）", url: item.twitter } : null,
                item.facebook ? { label: "Facebook", url: item.facebook } : null
              ].filter(Boolean);

              return cardLinks.length
                ? `<p class="card-links">${cardLinks
                    .map((l) => `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${l.label}</a>`)
                    .join("　")}</p>`
                : "";
            })()}

            <div class="card-action-row">
              ${(() => {
                const destination =
                  item.lat != null && item.lng != null
                    ? `${item.lat},${item.lng}`
                    : item.address || item.name;
                if (!destination) return `<span class="card-action-half"></span>`;
                const directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`;
                return `<a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener" class="card-action-half card-action-route" data-onsen-id="${escapeHtml(String(item.id))}" data-onsen-name="${escapeHtml(item.name || "")}">🚗 経路を確認する</a>`;
              })()}
              ${
                item.lat != null && item.lng != null
                  ? `<button type="button" class="show-on-map card-action-half" data-id="${escapeHtml(item.id ?? "")}">🗺 地図で確認する</button>`
                  : ""
              }
            </div>
            <div class="card-action-row">
              ${(() => {
                const status = myFacilityStatusMap[item.id] || {};
                return `
                  <button type="button" class="toggle-interested card-action-half${status.interested ? " active" : ""}" data-id="${escapeHtml(item.id ?? "")}">❤️ ここ気になる</button>
                  <button type="button" class="toggle-visited card-action-half${status.visited ? " active" : ""}" data-id="${escapeHtml(item.id ?? "")}">✅ 行ったことある</button>
                `;
              })()}
            </div>
          </article>
        `;
      })
      .join("");

    const showMoreButton = $("showMoreButton");
    if (showMoreButton) {
      showMoreButton.classList.toggle("hidden", filtered.length <= listDisplayLimit);
    }
  }

  // ---------------------------------------------------------
  // 温泉詳細画面
  // ---------------------------------------------------------

  function findItemById(id) {
    return (window.__onsenData || []).find(
      (item) => String(item.id) === String(id)
    );
  }

  async function fetchItemById(id) {
    const cached = findItemById(id);
    if (cached) return cached;

    if (supabaseClient) {
      const { data, error } = await supabaseClient
        .from(TABLE_NAME)
        .select("*")
        .eq("id", id)
        .single();

      if (error) {
        console.error("Supabase詳細取得エラー:", error);
        return null;
      }
      return data;
    }

    return null;
  }

  function detailField(label, value) {
    if (value === null || value === undefined || value === "") return "";
    return `
      <div class="detail-item">
        <dt>${escapeHtml(label)}</dt>
        <dd>${escapeHtml(value)}</dd>
      </div>
    `;
  }

  // 詳細画面：値がちょうど「不明／あり／なし」の項目を、絵文字・色付きのラベルにする
  // 男女で内容が同じタブは、女性側を消して「男性・女性」の表記もなくす
  function mergeCommonGender(root) {
    const strip = (s) => s.replace(/^\s*(🚹\s*男性|🚺\s*女性)\s*/, "");
    // 表示される文字と画像だけで比べる（見た目用のクラスや属性の違いは無視）
    const sig = (s) => { const cl = s.cloneNode(true); cl.querySelector("h3")?.remove(); return cl.textContent.replace(/\s+/g, " ").trim() + "|" + [...cl.querySelectorAll("img")].map((i) => i.getAttribute("src")).join(","); };
    const diag = /[?&]diag=1/.test(location.search);
    const diagLines = [];
    root.querySelectorAll("dt").forEach((dt) => { if (/ｼｬﾝﾌﾟｰ/.test(dt.textContent)) dt.classList.add("nowrap-label"); });
    // 休止時間の項目は、黄色い枠で囲む
    root.querySelectorAll(".detail-item dt, .detail-info-row .dir-label").forEach((l) => {
      if (/休止時間/.test(l.textContent)) l.closest(".detail-item, .detail-info-row")?.classList.add("pause-frame");
    });
    root.querySelectorAll(".dir-label").forEach((l) => { if (/追加の営業時間|自動販売機の種類|その他の情報|決済方法|お食事処の種類|売店コーナーの品揃え|休憩スペースの形式|ﾊﾞﾘｱﾌﾘｰ・大型車対応|マッサージ・リラクゼーション施設|施設の種類|浮き輪の貸し出し|1人あたりの利用時間|営業時間（マッサージ）|利用時間（休憩スペース）/.test(l.textContent)) l.classList.add("nowrap-label"); });
    ["facility", "sauna", "amenity", "locker"].forEach((k) => {
      const ms = [...root.querySelectorAll(`.detail-section[data-tab="${k}-male"]`)];
      const fs = [...root.querySelectorAll(`.detail-section[data-tab="${k}-female"]`)];
      if (!ms.length) return;
      let mm = ms;
      if (k === "locker" && ms.length > fs.length) mm = ms.filter((s) => !/靴箱/.test(s.querySelector("h3")?.textContent || ""));
      if (mm.length !== fs.length || !mm.every((s, i) => sig(s) === sig(fs[i]))) {
        if (diag) {
          diagLines.push(`【${k}】 男性${mm.length}件／女性${fs.length}件`);
          mm.forEach((s, i) => {
            if (!fs[i]) return;
            const A = sig(s).split(/ (?=[^ ]*[：:])| \| /), B = sig(fs[i]).split(/ (?=[^ ]*[：:])| \| /);
            const sa = sig(s), sb = sig(fs[i]);
            let p = 0; while (p < sa.length && sa[p] === sb[p]) p++;
            diagLines.push(`  最初に違う箇所\n  男性: …${sa.slice(Math.max(0, p - 25), p + 40)}\n  女性: …${sb.slice(Math.max(0, p - 25), p + 40)}`);
            void A; void B;
          });
        }
        return;
      }
      fs.forEach((s) => s.remove());
      root.querySelector(`#detailTabBar [data-tab-target="${k}-female"]`)?.remove();
      ms.forEach((s) => { const t = s.querySelector("h3"); if (t) t.textContent = strip(t.textContent); });
      const btn = root.querySelector(`#detailTabBar [data-tab-target="${k}-male"]`);
      if (btn) btn.textContent = strip(btn.textContent);
    });
    if (diag) {
      const pre = document.createElement("pre");
      pre.style.cssText = "white-space:pre-wrap;background:#fff8d6;border:1px solid #f0c93a;padding:8px;font-size:11px;margin:8px 0";
      pre.textContent = "【診断】男女で違う箇所\n" + (diagLines.join("\n") || "（男女のタブはすべて共通として統合されています）");
      root.prepend(pre);
    }
  }
  function decorateTriValues(root) {
    if (!root) return;
    const map = {
      "不明": { cls: "u-unknown", label: "🤷🏻‍♀️ 不明" },
      "あり": { cls: "u-free", label: "🙆🏻‍♀️ あり" },
      "なし": { cls: "u-ban", label: "🙅🏻‍♀️ なし" }
    };
    const makeChip = (text) => {
      const chip = document.createElement("span");
      chip.className = `usage-chip ${map[text].cls}`;
      chip.textContent = map[text].label;
      return chip;
    };
    // サウナ・ととのいタブの選択式の項目：値をバッジ表示にする
    const BADGE_LABELS = ["💰 サウナの料金", "🧖‍♀️ サウナの設置場所", "🕒 サウナの利用時間", "🔥 ストーブタイプ", "→ ストーブの台数", "→ 開催頻度", "→ 予約", "🚪 サウナ室のドア", "🚪 サウナ室内から出る際", "💡 照明の明るさ", "🏠 屋根・雨対策", "☀️ 日なた・日陰", "🧴 ｼｬﾝﾌﾟｰ・ｺﾝﾃﾞｨｼｮﾅｰ", "ドライヤー持ち込み", "💁 ロビー・受付", "🕒 営業時間（お食事処）", "🕒 営業時間（売店）", "🪙 利用料金"];
    const SPECIAL = {
      "別料金": ["c-yellow", "別料金"], "入浴料込み": ["c-blue", "入浴料込み"],
      "必要": ["c-red", "🙆🏻‍♀️ あり（予約必要）"], "不要": ["c-blue", "🙅🏻‍♀️ なし（予約不要）"],
      "利用時間あり": ["c-red", "利用時間あり"], "営業時間と同じ": ["c-blue", "営業時間と同じ"], "明るい": ["c-yellow", "☀️ 明るい"], "暗い": ["c-indigo", "🌙 暗い"], "不明": ["u-unknown", "🤷🏻‍♀️ 不明"]
    };
    root.querySelectorAll(".detail-item").forEach((item) => {
      const dt = item.querySelector("dt");
      const dd = item.querySelector("dd");
      if (!dt || !dd || dd.children.length) return;
      if (!BADGE_LABELS.includes((dt.textContent || "").trim())) return;
      const text = (dd.textContent || "").trim();
      if (!text) return;
      const sp = SPECIAL[text] || ["c-neutral", text];
      dd.textContent = "";
      const chip = document.createElement("span");
      let cls = sp[0];
      const lab = (dt.textContent || "").trim();
      if (/屋根・雨対策/.test(lab)) {
        const t = ROOF_NORM[text] || text;
        const m = { "全設置": ["c-blue", "🙆🏻‍♀️ 全設置"], "一部あり": ["c-yellow", "🙋🏻‍♀️ 一部あり"], "設置なし": ["c-red", "🙅🏻‍♀️ 設置なし"] }[t];
        if (m) { sp[0] = m[0]; sp[1] = m[1]; cls = m[0]; }
      } else if (/日なた・日陰/.test(lab)) {
        const m = { "日なた": ["c-yellow", "☀️ 日なた"], "一部日陰": ["c-green", "🌥️ 一部日陰"], "日陰": ["c-blue", "☁️ 日陰"] }[text];
        if (m) { sp[0] = m[0]; sp[1] = m[1]; cls = m[0]; }
      }
      if (/ｼｬﾝﾌﾟｰ・ｺﾝﾃﾞｨｼｮﾅｰ|シャンプー・コンディショナー/.test(lab) && SHAMPOO_CHIPS[text]) {
        sp[0] = SHAMPOO_CHIPS[text][0]; sp[1] = SHAMPOO_CHIPS[text][1]; cls = sp[0];
      } else if (/営業時間（お食事処）|営業時間（売店）/.test(lab)) {
        const m = { "24時間営業": ["c-yellow", "24時間営業"], "施設の営業時間と同じ": ["c-blue", "施設の営業時間と同じ"], "営業時間あり": ["c-red", "営業時間あり"], "利用時間あり": ["c-red", "利用時間あり"] }[text];
        if (m) { sp[0] = m[0]; sp[1] = m[1]; cls = m[0]; }
      } else if (/ロビー・受付/.test(lab)) {
        const m = { "両方設置": ["c-purple", "🙆🏻‍♀️ 両方設置"], "男性用のみ": ["c-blue", "🚹 男性用のみ"], "女性用のみ": ["c-red", "🚺 女性用のみ"] }[text];
        if (m) { sp[0] = m[0]; sp[1] = m[1]; cls = m[0]; }
      } else if (/ドライヤー持ち込み/.test(lab)) {
        const m = { "可能": ["c-blue", "🙆🏻‍♀️ 可能"], "禁止": ["c-red", "🙅🏻‍♀️ 禁止"] }[text];
        if (m) { sp[0] = m[0]; sp[1] = m[1]; cls = m[0]; }
      } else if (/^🪙 利用料金/.test(lab)) {
        const m = { "有料": ["c-yellow", "有料"], "無料": ["c-blue", "無料"] }[text];
        if (m) { sp[0] = m[0]; sp[1] = m[1]; cls = m[0]; }
      }
      if (/設置場所/.test(lab) && /サウナ|水風呂/.test(lab)) cls = { "屋内": "c-lime", "屋外": "c-sky", "両方設置": "c-pink" }[text] || cls;
      else if (/サウナ室のドア|サウナ室内から出る際/.test(lab) && cls === "c-neutral") cls = "c-peach";
      chip.className = `usage-chip ${cls}`;
      chip.textContent = sp[1];
      dd.appendChild(chip);
      item.classList.add("tri-row");
    });
    // ① 「項目名：値」の並び → 左に項目名・右にラベル（利用時の注意事項と同じ行表示）
    root.querySelectorAll(".detail-item").forEach((item) => {
      const dt = item.querySelector("dt");
      const dd = item.querySelector("dd");
      if (!dt || !dd || dd.children.length) return;
      const text = (dd.textContent || "").trim();
      if (!map[text]) return;
      dd.textContent = "";
      dd.appendChild(makeChip(text));
      item.classList.add("tri-row");
    });
    // ② 「小見出し＋値だけの1行」の並び → 同じく1行表示にまとめる
    root.querySelectorAll("h4.detail-subhead").forEach((head) => {
      const next = head.nextElementSibling;
      if (!next || !/(^|\s)detail-note(-tight)?(\s|$)/.test(next.className) || next.children.length) return;
      const text = (next.textContent || "").trim();
      if (!map[text]) return;
      const row = document.createElement("div");
      row.className = "usage-detail-row";
      const label = document.createElement("span");
      label.textContent = head.textContent;
      row.appendChild(label);
      row.appendChild(makeChip(text));
      head.replaceWith(row);
      next.remove();
    });
  }

  // 浴場・サウナタブ：「小見出し(項目名)＋タグ／値だけの1行」を、左に項目名・右に値の1行表示にまとめる
  function rowizeLabelValue(root) {
    if (!root) return;
    const triMap = {
      "不明": ["u-unknown", "🤷🏻‍♀️ 不明"],
      "あり": ["u-free", "🙆🏻‍♀️ あり"],
      "なし": ["u-ban", "🙅🏻‍♀️ なし"]
    };
    root.querySelectorAll('.detail-section[data-tab^="sauna-"] p.field-title, .detail-section[data-tab^="sauna-"] p.field-subtitle, .detail-section[data-tab^="facility-"] p.field-title, .detail-section[data-tab^="facility-"] p.field-subtitle, .detail-section[data-tab^="amenity-"] p.field-title, .detail-section[data-tab^="amenity-"] p.field-subtitle, .detail-section[data-tab^="locker-"] p.field-title, .detail-section[data-tab^="locker-"] p.field-subtitle, .detail-section[data-tab="toilet"] p.field-title, .detail-section[data-tab="toilet"] p.field-subtitle, .detail-section[data-tab="dining"] p.field-title, .detail-section[data-tab="dining"] p.field-subtitle, .detail-section[data-tab="rest-massage"] p.field-title, .detail-section[data-tab="rest-massage"] p.field-subtitle, .detail-section[data-tab="rental-misc"] p.field-title, .detail-section[data-tab="rental-misc"] p.field-subtitle, .detail-section[data-tab="parking"] p.field-title, .detail-section[data-tab="parking"] p.field-subtitle').forEach((label) => {
      const next = label.nextElementSibling;
      if (!next) return;
      if (/売店コーナーの品揃え|コワーキングスペースの特徴|メニュー・料金/.test(label.textContent || "")) return; // 長い項目名は元の表示（見出し＋下にタグ）のまま
      const isList = next.tagName === "UL" && next.classList.contains("rental-list");
      const isTags = next.classList.contains("detail-tags") || isList;
      const isNote = /(^|\s)detail-note-tight(\s|$)/.test(next.className) && !next.children.length;
      if (!isTags && !isNote) return;
      const row = document.createElement("div");
      row.className = "usage-detail-row detail-info-row";
      const l = document.createElement("span");
      l.className = "dir-label";
      l.textContent = label.textContent;
      const v = document.createElement("span");
      v.className = "dir-value";
      if (isList) {
        const wrap = document.createElement("div");
        wrap.className = "detail-tags";
        next.querySelectorAll("li").forEach((li) => {
          const chip = document.createElement("span");
          chip.className = "badge";
          chip.textContent = li.textContent;
          wrap.appendChild(chip);
        });
        v.appendChild(wrap);
      } else if (isTags) {
        v.appendChild(next.cloneNode(true));
      } else {
        const text = (next.textContent || "").trim();
        if (triMap[text]) {
          const chip = document.createElement("span");
          chip.className = `usage-chip ${triMap[text][0]}`;
          chip.textContent = triMap[text][1];
          v.appendChild(chip);
        } else if (text === "情報がありません。") {
          const chip = document.createElement("span");
          chip.className = "usage-chip u-unknown";
          chip.textContent = triMap["不明"][1];
          v.appendChild(chip);
        } else v.textContent = text;
      }
      row.appendChild(l); row.appendChild(v);
      label.replaceWith(row);
      next.remove();
    });
  }

  function detailPhoneField(label, phone) {
    if (!phone) return "";

    const telHref = phone.replace(/[^0-9+]/g, "");
    return `
      <div class="detail-item">
        <dt>${escapeHtml(label)}</dt>
        <dd><a class="detail-phone" href="tel:${escapeHtml(telHref)}">${escapeHtml(phone)}</a></dd>
      </div>
    `;
  }

  // 「左：項目名／右：値」の1行表示（利用時の注意事項・不明/あり/なしと同じ見た目）
  const DETAIL_UNKNOWN_CHIP = `<span class="usage-chip u-unknown">🤷🏻‍♀️ 不明</span>`;
  function detailRow(label, valueHtml, extraClass = "") {
    return `<div class="usage-detail-row detail-info-row${extraClass ? ` ${extraClass}` : ""}"><span class="dir-label">${label}</span><span class="dir-value">${valueHtml ? String(valueHtml).replace(/>\s+</g, "><").trim() : DETAIL_UNKNOWN_CHIP}</span></div>`;
  }
  // 「ラベル：値」の形の文字列(HTML)を1行表示に変える
  const DETAIL_LIST_EMPTY = ""; 
  function detailRowT(label, text) {
    return detailRow(label, text === null || text === undefined || text === "" ? "" : escapeHtml(String(text)));
  }
  // 「2024-05-12」→「2024年 5月12日」（年だけ・年月だけでもOK）
  function formatJaDate(str) {
    if (!str) return "";
    const m = String(str).match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/);
    if (!m) return String(str);
    return `${m[1]}年${m[2] ? ` ${Number(m[2])}月` : ""}${m[3] ? `${Number(m[3])}日` : ""}`;
  }
  // 男児・女児の年齢：「◯歳以下・小学◯年生まで」（片方だけならそのまま）。男児は青・女児はピンク
  function childLimitRow(label, age, grade, kind) {
    const has = (v) => v !== null && v !== undefined && v !== "";
    const parts = [];
    if (has(age)) parts.push(`${escapeHtml(String(age))}歳以下`);
    if (has(grade)) parts.push(`小学${escapeHtml(String(grade))}年生まで`);
    if (!parts.length) return detailRow(label, "");
    return detailRow(label, `<span class="usage-chip child-chip child-${kind}">${parts.join("・")}</span>`);
  }
  // ---------- 家族・貸切風呂 ----------
  const PB_AMENITIES = ["🧴 シャンプー・コンディショナー", "🧴 ボディソープ", "🧼 石鹸", "🧴 洗顔フォーム（浴場内）", "🧴 クレンジング（浴場内）", "🪣 洗面器・桶", "🪑 浴場内の椅子", "🪑 シャワーチェア", "🔌 ドライヤー", "🧺 タオル"];
  const PB_SHAPES = ["個別風呂", "露天風呂・半露天風呂", "壺湯", "釜風呂", "檜風呂", "岩風呂・石風呂", "寝湯・寝ころび湯", "立ち湯", "腰掛け湯", "洞窟風呂", "海水風呂", "五右衛門風呂", "木風呂", "傾斜型風呂"];
  const PB_FUNCS = ["炭酸泉・人工炭酸泉", "電気風呂", "ジェットバス", "バイブラバス", "打たせ湯", "薬湯", "香り湯", "源泉掛け流し浴槽", "循環浴槽", "加温浴槽", "高温湯", "ぬるま湯", "冷泉湯", "砂湯", "泥湯"];
  let pbTypeSeq = 0;

  function triChipHtml(v) {
    if (v === "あり") return `<span class="usage-chip u-free">🙆🏻‍♀️ あり</span>`;
    if (v === "なし") return `<span class="usage-chip u-ban">🙅🏻‍♀️ なし</span>`;
    return `<span class="usage-chip u-unknown">🤷🏻‍♀️ 不明</span>`;
  }

  const SHAMPOO_CHIPS = {
    "シャンプーのみ": ["c-sky", "シャンプーのみ"], "コンディショナーのみ": ["c-green", "コンディショナーのみ"],
    "両方別々に設置": ["c-orange", "🙆🏻‍♀️ 両方別々に設置"], "両方なし": ["c-red", "🙅🏻‍♀️ 両方なし"], "リンスインシャンプー": ["c-pink", "リンスインシャンプー"]
  };
  function shampooChipHtml(v) {
    const m = SHAMPOO_CHIPS[v];
    return m ? `<span class="usage-chip ${m[0]}">${escapeHtml(m[1])}</span>` : triChipHtml(v);
  }
  document.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t && t.name === "pbCapacityStatus") {
      $("pbCapacityWrap")?.classList.toggle("hidden", t.value !== "人数あり");
      refreshWheelFields();
    }
    if (t && t.type === "checkbox" && t.name && EXCL_RE.test(t.name) && t.checked && (t.value === "不明" || t.value === "なし" || t.value === "特になし")) {
      document.querySelectorAll(`input[name="${t.name}"]`).forEach((b) => { if (b !== t) b.checked = false; });
      const oc = $(`${t.name}OtherCheck`);
      if (oc) { oc.checked = false; $(`${t.name}Other`)?.classList.add("hidden"); }
      if (t.name === "parkingConditions") { const f = $("parkingFreeHoursCheck"); if (f) f.checked = false; $("parkingFreeHoursWrap")?.classList.add("hidden"); }
    }
    if (t && t.type === "checkbox" && t.name && EXCL_RE.test(t.name) && t.checked && t.value !== "不明" && t.value !== "なし" && t.value !== "特になし") {
      document.querySelectorAll(`input[name="${t.name}"]`).forEach((b) => { if (b.value === "不明" || b.value === "なし" || b.value === "特になし") b.checked = false; });
    }
    if (t && t.id === "parkingFreeHoursCheck") {
      $("parkingFreeHoursWrap")?.classList.toggle("hidden", !t.checked);
      if (t.checked) document.querySelectorAll('input[name="parkingConditions"][value="特になし"]').forEach((b) => { b.checked = false; });
      refreshWheelFields();
      // チェックした直後に、分数を選ぶホイールを開く
      if (t.checked && !$("parkingFreeHours")?.value) {
        const wb = document.querySelector('.date-wheel-btn[data-number-id="parkingFreeHours"]');
        setTimeout(() => wb?.click(), 50);
      }
    }
    if (t && t.name && EXCL_RE.test(t.name)) syncExclusive(t.name);
    if (t && t.id && /OtherCheck$/.test(t.id) && EXCL_RE.test(t.id.replace(/OtherCheck$/, ""))) syncExclusive(t.id.replace(/OtherCheck$/, ""));
  });
  const EXCL_RE = /^((male|female)(LockerKeyType|LockerWristbandType|LockerWristbandUse|LockerSize|ShoeboxType|ShoeboxKeyType)|pbShowerType|toiletTypes|restaurantTypes|restSpaceType|massageTypes|parkingConditions|parkingAccessible)$/;
  function syncExclusive(name) {
    const boxes = [...document.querySelectorAll(`input[name="${name}"]`)];
    const lock = boxes.find((b) => b.checked && (b.value === "不明" || b.value === "なし" || b.value === "特になし"));
    boxes.forEach((b) => { b.disabled = !!lock && b !== lock; });
    if (name === "parkingConditions") { const f = $("parkingFreeHoursCheck"); if (f) f.disabled = !!lock; }
    const oc = $(`${name}OtherCheck`);
    if (oc) oc.disabled = !!lock;
    // 「不明」「なし」以外を選んだら、「不明」「なし」は外す
    if (!lock) {
      const other = boxes.some((b) => b.checked) || (oc && oc.checked);
      boxes.forEach((b) => { if (b.value === "不明" || b.value === "なし" || b.value === "特になし") b.disabled = false; });
      void other;
    }
  }
  function syncAllExclusive() {
    ["male", "female"].forEach((g) => ["LockerKeyType", "LockerWristbandType", "LockerWristbandUse", "LockerSize", "ShoeboxType", "ShoeboxKeyType"].forEach((n) => syncExclusive(g + n)));
    syncExclusive("pbShowerType"); syncExclusive("toiletTypes"); syncExclusive("restaurantTypes"); syncExclusive("restSpaceType"); syncExclusive("massageTypes"); syncExclusive("parkingConditions"); syncExclusive("parkingAccessible");
  }
  const PB_COLORS = ["pink", "orange", "yellow", "green", "blue"];
  const PB_MURAL_TYPES = ["タイルアート", "ペンキ絵", "陶板画・陶磁器装飾", "レリーフ・立体装飾", "ステンドグラス", "ガラスモザイク", "石材装飾", "木彫・木製装飾", "解説パネル（温泉・地域・歴史など）"];
  const PB_MURAL_MOTIFS = ["自然・風景", "海・水辺", "花・植物", "動物・生き物", "建築・名所", "人物", "神話・伝説", "幾何学模様", "抽象・芸術"];
  const PB_MURAL_PLACES = ["浴室壁面", "浴槽周辺", "浴室天井", "窓・開口部"];
  function recolorPbTypes() {
    document.querySelectorAll("#pbTypeRows .pb-type").forEach((el, i) => {
      PB_COLORS.forEach((cl) => el.classList.remove(`fb-${cl}`));
      el.classList.add("frame-box", `fb-${PB_COLORS[i % PB_COLORS.length]}`);
    });
  }
  function addPbType(data = {}) {
    const box = $("pbTypeRows");
    if (!box) return;
    if (box.children.length >= 10) { alert("浴場の種類は10件まで追加できます。"); return; }
    const id = ++pbTypeSeq;
    const shapes = Array.isArray(data.shape) ? data.shape : [];
    const funcs = Array.isArray(data.function) ? data.function : [];
    const otherShape = shapes.filter((v) => !PB_SHAPES.includes(v)).join("、");
    const otherFunc = funcs.filter((v) => !PB_FUNCS.includes(v)).join("、");
    const mural = ["あり", "なし"].includes(data.mural) ? data.mural : "不明";
    const mTypes = Array.isArray(data.mural_type) ? data.mural_type : [];
    const mMotifs = Array.isArray(data.mural_motif) ? data.mural_motif : [];
    const mPlaces = Array.isArray(data.mural_place) ? data.mural_place : [];
    const checks = (name, list, sel) => list.map((v) => `<label><input type="checkbox" class="${name}" value="${escapeHtml(v)}"${sel.includes(v) ? " checked" : ""}>${escapeHtml(v)}</label>`).join("");
    const el = document.createElement("div");
    el.className = "pb-type";
    el.innerHTML = `
      <div class="pb-type-head"><b>♨️ 浴場の種類</b><button type="button" class="remove-rental pb-type-del" aria-label="この種類を削除">×</button></div>
      <label class="compact-top">名称・部屋名（任意）<input type="text" class="pb-name" maxlength="30" placeholder="例：檜風呂の部屋／全部屋共通" value="${escapeHtml(data.name || "")}"></label>
      <p class="field-title">♨️ 浴槽の形状</p>
      <div class="checks closed-badges">${checks("pb-shape", PB_SHAPES, shapes)}</div>
      <input type="text" class="pb-shape-other compact-top" placeholder="その他の形状（任意）" value="${escapeHtml(otherShape)}">
      <p class="field-title">🛀 浴槽の機能・種類</p>
      <div class="checks closed-badges">${checks("pb-func", PB_FUNCS, funcs)}</div>
      <input type="text" class="pb-func-other compact-top" placeholder="その他の機能・種類（任意）" value="${escapeHtml(otherFunc)}">
      <p class="field-title">🌊 壁画・装飾</p>
      <div class="checks closed-badges">${["不明", "あり", "なし"].map((v) => `<label><input type="radio" class="pb-mural" name="pbMural${id}" value="${v}"${v === mural ? " checked" : ""}>${v}</label>`).join("")}</div>
      <input type="text" class="pb-mural-note compact-top" placeholder="壁画・装飾の内容（任意）" value="${escapeHtml(data.mural_note || "")}">
      <div class="fold pb-mural-detail${mural === "あり" ? "" : " hidden"}"><p class="fold-title">🌊 壁画・装飾の詳細（種類・絵柄・設置場所）</p>
        <p class="field-title">→ 装飾の種類（複数選択可）</p>
        <div class="checks closed-badges">${checks("pb-mtype", PB_MURAL_TYPES, mTypes)}</div>
        <input type="text" class="pb-mtype-other compact-top" placeholder="その他の装飾の種類（任意）" value="${escapeHtml(mTypes.filter((v) => !PB_MURAL_TYPES.includes(v)).join("、"))}">
        <p class="field-title">→ 絵柄・モチーフ（複数選択可）</p>
        <div class="checks closed-badges">${checks("pb-mmotif", PB_MURAL_MOTIFS, mMotifs)}</div>
        <input type="text" class="pb-mmotif-other compact-top" placeholder="その他の絵柄・モチーフ（任意）" value="${escapeHtml(mMotifs.filter((v) => !PB_MURAL_MOTIFS.includes(v)).join("、"))}">
        <p class="field-title">→ 設置場所（複数選択可）</p>
        <div class="checks closed-badges">${checks("pb-mplace", PB_MURAL_PLACES, mPlaces)}</div>
        <input type="text" class="pb-mplace-other compact-top" placeholder="その他の設置場所（任意）" value="${escapeHtml(mPlaces.filter((v) => !PB_MURAL_PLACES.includes(v)).join("、"))}">
      </div>`;
    box.appendChild(el);
    el.querySelectorAll(".pb-mural").forEach((r) => r.addEventListener("change", () => {
      el.querySelector(".pb-mural-detail")?.classList.toggle("hidden", el.querySelector(".pb-mural:checked")?.value !== "あり");
    }));
    recolorPbTypes();
  }

  function collectPbTypes() {
    const out = [];
    document.querySelectorAll("#pbTypeRows .pb-type").forEach((el) => {
      const shapeOther = el.querySelector(".pb-shape-other")?.value.trim();
      const funcOther = el.querySelector(".pb-func-other")?.value.trim();
      const entry = {
        name: el.querySelector(".pb-name")?.value.trim() || "",
        shape: [...el.querySelectorAll(".pb-shape:checked")].map((x) => x.value).concat(shapeOther ? [shapeOther] : []),
        function: [...el.querySelectorAll(".pb-func:checked")].map((x) => x.value).concat(funcOther ? [funcOther] : []),
        mural: el.querySelector(".pb-mural:checked")?.value || "不明",
        mural_note: el.querySelector(".pb-mural-note")?.value.trim() || ""
      };
      const grp = (cls, other) => {
        const o = el.querySelector(other)?.value.trim();
        return [...el.querySelectorAll(`${cls}:checked`)].map((x) => x.value).concat(o ? [o] : []);
      };
      if (entry.mural === "あり") {
        entry.mural_type = grp(".pb-mtype", ".pb-mtype-other");
        entry.mural_motif = grp(".pb-mmotif", ".pb-mmotif-other");
        entry.mural_place = grp(".pb-mplace", ".pb-mplace-other");
      }
      if (entry.name || entry.shape.length || entry.function.length || entry.mural !== "不明" || entry.mural_note) out.push(entry);
    });
    return out;
  }

  // ---- 宿泊施設（客室・チェックイン/アウト・備考） ----
  let accRoomSeq = 0;
  function addAccRoom(data = {}) {
    const box = $("accRoomRows");
    if (!box) return;
    if (box.children.length >= 10) { alert("部屋は10件まで追加できます。"); return; }
    const el = document.createElement("div");
    const seq = ++accRoomSeq, idPe = `accP-${seq}`, idFe = `accF-${seq}`;
    NUMBER_WHEELS[idPe] = NUMBER_WHEELS.__accPeople; NUMBER_WHEELS[idFe] = NUMBER_WHEELS.__accFee;
    el.className = "pb-type acc-room";
    el.innerHTML = `
      <div class="pb-type-head"><b>🛏 部屋・プラン</b><button type="button" class="remove-rental acc-room-del" aria-label="この部屋を削除">×</button></div>
      <label class="compact-top"><span class="frame-title acc-title">🛏 部屋名など（任意）</span><textarea class="acc-name auto-grow" rows="1" maxlength="80" placeholder="例：ゲストハウス（相部屋）／和室">${escapeHtml(data.name || "")}</textarea></label>
      <div class="acc-wheels compact-top">
        <div class="wheel-field"><p class="field-title frame-title acc-title">👥 人数</p><button type="button" class="date-wheel-btn is-empty" data-number-id="${idPe}">選択してください</button><input type="number" id="${idPe}" class="acc-people" style="display:none" value="${escapeHtml(data.people ?? "")}"></div>
        <div class="wheel-field"><p class="field-title frame-title acc-title">💰 料金</p><button type="button" class="date-wheel-btn is-empty" data-number-id="${idFe}">選択してください</button><input type="number" id="${idFe}" class="acc-fee" style="display:none" value="${escapeHtml(data.fee ?? "")}"></div>
      </div>
      <label class="compact-top">料金の単位
        <select class="acc-unit">
          <option value="">指定なし</option>
          <option value="room"${data.unit === "room" ? " selected" : ""}>1室あたり</option>
          <option value="person"${data.unit === "person" ? " selected" : ""}>1人あたり</option>
        </select>
      </label>`;
    box.appendChild(el);
    refreshWheelFields();
    const ta = el.querySelector("textarea.auto-grow");
    if (ta) autosizeTextarea(ta);
  }
  function collectAccommodation() {
    const on = radioValue("accommodationStatus") === "あり";
    const rooms = [];
    if (on) {
      document.querySelectorAll("#accRoomRows .acc-room").forEach((el) => {
        const name = el.querySelector(".acc-name")?.value.trim() || "";
        const people = el.querySelector(".acc-people")?.value.trim() || "";
        const fee = el.querySelector(".acc-fee")?.value.trim() || "";
        const unit = el.querySelector(".acc-unit")?.value || "";
        if (name || people || fee) rooms.push({ name, people: people === "" ? null : Number(people), fee: fee === "" ? null : Number(fee), unit });
      });
    }
    return {
      accommodation_rooms: on ? rooms : [],
      accommodation_checkin_start: on ? timeValue("accCheckinStart") : "",
      accommodation_checkin_end: on ? timeValue("accCheckinEnd") : "",
      accommodation_checkout: on ? timeValue("accCheckout") : "",
      accommodation_note: on ? ($("accNote")?.value.trim() || "") : ""
    };
  }
  function setTimeStrict(prefix, hhmm) {
    const [h, m] = String(hhmm || "").split(":");
    if ($(`${prefix}Hour`)) $(`${prefix}Hour`).value = h || "";
    if ($(`${prefix}Minute`)) {
      const sel = $(`${prefix}Minute`);
      if (m && ![...sel.options].some((o) => o.value === m)) sel.add(new Option(m, m));
      sel.value = m || "";
    }
  }
  function resetAccommodation() {
    const box = $("accRoomRows");
    if (box) { box.innerHTML = ""; addAccRoom(); }
    ["accCheckinStart", "accCheckinEnd", "accCheckout"].forEach((p) => setTimeStrict(p, ""));
    setValue("accNote", "");
  }
  function populateAccommodation(item) {
    const box = $("accRoomRows");
    if (box) {
      box.innerHTML = "";
      const list = Array.isArray(item.accommodation_rooms) ? item.accommodation_rooms : [];
      if (list.length) list.forEach((r) => addAccRoom(r)); else addAccRoom();
    }
    setTimeStrict("accCheckinStart", item.accommodation_checkin_start);
    setTimeStrict("accCheckinEnd", item.accommodation_checkin_end);
    setTimeStrict("accCheckout", item.accommodation_checkout);
    setValue("accNote", item.accommodation_note || "");
    if ($("accNote")) autosizeTextarea?.($("accNote"));
  }
  // 詳細画面：宿泊施設の中身（あり の時だけ）
  function renderAccommodationDetail(item) {
    if (item.accommodation_status !== "あり") return "";
    const rooms = (Array.isArray(item.accommodation_rooms) ? item.accommodation_rooms : []).filter((r) => r && (r.name || r.people || r.fee));
    const roomRows = rooms.map((r) => {
      const hasP = r.people !== null && r.people !== undefined && r.people !== "";
      const hasF = r.fee !== null && r.fee !== undefined && r.fee !== "";
      const unitText = r.unit === "person" ? "/人" : r.unit === "room" ? "/室" : "";
      const feeText = hasF ? (Number(r.fee) === 10000 ? `10,000円以上${unitText}` : `${Number(r.fee).toLocaleString("ja-JP")}円${unitText}`) : "";
      return `<div class="acc-box">
        <p class="frame-title acc-title">🛏 ${escapeHtml(r.name || "客室")}</p>
        ${hasP ? detailRow("👥 人数", escapeHtml(wheelText(r.people, 10, "人"))) : ""}
        ${hasF ? detailRow("💰 料金", escapeHtml(feeText)) : ""}
      </div>`;
    }).join("");
    const ci = item.accommodation_checkin_start || item.accommodation_checkin_end
      ? `${ft(item.accommodation_checkin_start) || "?"} 〜 ${ft(item.accommodation_checkin_end) || ""}` : "";
    const co = item.accommodation_checkout ? ft(item.accommodation_checkout) : "";
    const links = [
      [item.website, "公式サイト"],
      [item.instagram, "Instagram"],
      [item.twitter, "X（旧Twitter）"],
      [item.facebook, "Facebook"]
    ].find(([u]) => u && /^https?:\/\//i.test(String(u)));
    return `
      <div class="acc-detail">
        ${fxNameRow(item, "accommodation")}
        ${roomRows}
        ${ci ? detailRow("🕒 チェックイン", escapeHtml(ci)) : ""}
        ${co ? detailRow("🕘 チェックアウト", escapeHtml(co)) : ""}
        ${fxPhoneRow(item, "accommodation")}
        ${item.accommodation_note ? `<p class="field-title">📝 宿泊の備考</p><p class="detail-note">${escapeHtml(item.accommodation_note)}</p>` : ""}
        ${noteImgs(item, "accommodation_note")}
        ${links ? `
        <p class="detail-note">宿泊に関する情報は公式サイトやSNS等をご覧下さい</p>
        <div class="detail-jump"><a class="secondary detail-link-button" href="${escapeHtml(links[0])}" target="_blank" rel="noopener noreferrer">🔗 この施設の${links[1]}はこちら</a></div>` : ""}
      </div>`;
  }

  function resetPrivateBath() {
    const box = $("pbTypeRows");
    if (box) { box.innerHTML = ""; addPbType(); }
    $("pbCapacityWrap")?.classList.add("hidden");
    $("pbShowerTypeOther")?.classList.add("hidden");
  }

  function populatePrivateBath(item) {
    setValue("pbDuration", item.private_bath_duration);
    const cnt = item.private_bath_count;
    setValue("pbCount", cnt == null || cnt === "" || cnt === "不明" ? "" : cnt === "20以上" ? "20" : cnt === "10以上" ? "10" : cnt);
    setRadioValue("pbCapacityStatus", item.private_bath_capacity_status);
    setValue("pbCapacity", item.private_bath_capacity);
    setRadioValue("pbReservation", item.private_bath_reservation);
    setRadioValue("pbColdBath", item.private_bath_cold_bath);
    setRadioValue("pbSauna", item.private_bath_sauna);
    setRadioValue("pbRelax", item.private_bath_relax_space);
    {
      const rm = Array.isArray(item.private_bath_reservation_methods) ? item.private_bath_reservation_methods : [];
      const knownRm = ["電話", "メール", "インターネット", "受付カウンター"];
      document.querySelectorAll('input[name="pbReservationMethod"]').forEach((cb) => { cb.checked = rm.includes(cb.value); });
      const otherRm = rm.filter((v) => !knownRm.includes(v));
      if ($("pbReservationMethodOtherCheck")) $("pbReservationMethodOtherCheck").checked = otherRm.length > 0;
      setValue("pbReservationMethodOther", otherRm.join("、"));
      $("pbReservationMethodOther")?.classList.toggle("hidden", !otherRm.length);
      $("pbReservationWrap")?.classList.toggle("hidden", !["要予約", "当日予約可"].includes(item.private_bath_reservation));
    }
    $("pbCapacityWrap")?.classList.toggle("hidden", item.private_bath_capacity_status !== "人数あり");
    const box = $("pbTypeRows");
    if (box) {
      box.innerHTML = "";
      const list = Array.isArray(item.private_bath_types) ? item.private_bath_types : [];
      if (list.length) list.forEach((t) => addPbType(t)); else addPbType();
    }
    const ss = Array.isArray(item.private_bath_shower_type) ? item.private_bath_shower_type : [];
    const known = ["押すタイプ", "レバータイプ", "不明"];
    document.querySelectorAll('input[name="pbShowerType"]').forEach((cb) => { cb.checked = ss.includes(cb.value); });
    const other = ss.filter((v) => !known.includes(v));
    if ($("pbShowerTypeOtherCheck")) $("pbShowerTypeOtherCheck").checked = other.length > 0;
    setValue("pbShowerTypeOther", other.join("、"));
    $("pbShowerTypeOther")?.classList.toggle("hidden", !other.length);
    setRadioValue("pbFaucet", item.private_bath_faucet);
    setRadioValue("pbTrash", item.private_bath_trash);
    setRadioValue("pbHandrail", item.private_bath_handrail);
    const am = item.private_bath_amenities && typeof item.private_bath_amenities === "object" ? item.private_bath_amenities : {};
    PB_AMENITIES.forEach((label, i) => setRadioValue(`pbAmenity${i}`, am[label] || "不明"));
    setRadioValue("pbToilet", item.private_bath_toilet);
    setValue("pbNote", item.private_bath_note);
    refreshWheelFields();
    if (typeof refreshTriToggles === "function") refreshTriToggles();
  }

  function renderPrivateBathDetail(item) {
    const cnt = item.private_bath_count;
    const cntText = cnt == null || cnt === "" || cnt === "不明" ? "" : /以上$/.test(cnt) ? `${String(cnt).replace("以上", "")}個以上` : `${cnt}個`;
    const capText = item.private_bath_capacity_status === "人数あり" && item.private_bath_capacity != null
      ? (Number(item.private_bath_capacity) >= 10 ? "10人以上" : `${item.private_bath_capacity}人`)
      : item.private_bath_capacity_status && item.private_bath_capacity_status !== "不明" ? item.private_bath_capacity_status : "";
    const types = Array.isArray(item.private_bath_types) && item.private_bath_types.length ? item.private_bath_types : [{}];
    const typeHtml = types.map((t, i) => {
      const title = t.name ? `♨️ ${t.name}` : types.length > 1 ? `♨️ 浴場の種類 ${i + 1}` : "";
      const mural = t.mural === "あり" ? `<span class="usage-chip u-free">🙆🏻‍♀️ あり</span>${t.mural_note ? ` ${escapeHtml(t.mural_note)}` : ""}` : triChipHtml(t.mural);
      const mDetail = t.mural === "あり" ? `
        <div class="fold-detail"><p class="fold-title">🌊 壁画・装飾の詳細</p>
          <p class="field-title">→ 装飾の種類</p>
          ${detailTags2(t.mural_type, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-title">→ 絵柄・モチーフ</p>
          ${detailTags2(t.mural_motif, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-title">→ 設置場所</p>
          ${detailTags2(t.mural_place, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
        </div>` : "";
      return `<div class="frame-box fb-${PB_COLORS[i % PB_COLORS.length]}">
        ${title ? `<p class="frame-title">${escapeHtml(title)}</p>` : ""}
        ${detailRow("♨️ 浴槽の形状", detailTags2(t.shape, 9))}
        ${detailRow("🛀 浴槽の機能・種類", detailTags2(t.function, 9))}
        ${detailRow("🌊 壁画・装飾", mural)}${mDetail}
      </div>`;
    }).join("");
    const am = item.private_bath_amenities && typeof item.private_bath_amenities === "object" ? item.private_bath_amenities : {};
    return `
      ${detailRowT("⏱ 時間", item.private_bath_duration != null && item.private_bath_duration !== "" ? `${item.private_bath_duration}分` : "")}
      ${detailRowT("🔢 貸切風呂の個数", cntText)}
      ${detailRowT("👤 定員", capText)}
      ${detailRow("💧 水風呂", triChipHtml(item.private_bath_cold_bath || "不明"))}
      ${detailRow("🧖‍♀️ プライベートサウナ", triChipHtml(item.private_bath_sauna || "不明"))}
      ${detailRow("🪑 ととのいスペース", triChipHtml(item.private_bath_relax_space || "不明"))}
      ${(() => {
        const rv = item.private_bath_reservation;
        if (!rv || rv === "不明") return "";
        const chip = rv === "要予約" ? `<span class="usage-chip c-red">🙆🏻‍♀️ 要予約</span>` : rv === "当日予約可" ? `<span class="usage-chip c-yellow">🙋🏻‍♀️ 当日予約可</span>` : `<span class="usage-chip c-blue">🙅🏻‍♀️ 予約不要</span>`;
        const em = { "電話": "📞 電話", "メール": "✉️ メール", "インターネット": "💻 インターネット", "受付カウンター": "👩🏻‍💻 受付カウンター" };
        const ms = Array.isArray(item.private_bath_reservation_methods) ? item.private_bath_reservation_methods.map((m) => em[m] || m) : [];
        return detailRow("📞 予約", chip) + (rv !== "予約不要" && ms.length ? detailRow("→ 予約方法", detailTags2(ms, 9)) : "");
      })()}
      ${typeHtml}
      <div class="detail-gap"></div>
      ${detailRow("🚿 シャワーの種類", detailTags(item.private_bath_shower_type))}
      ${detailRow("🚰 吐水口・カラン", triChipHtml(item.private_bath_faucet))}
      ${detailRow("🗑 くず入れ（浴室内）", triChipHtml(item.private_bath_trash))}
      ${detailRow("🛀 手すり", triChipHtml(item.private_bath_handrail))}
      ${detailRow("🚽 個室内のトイレ", triChipHtml(item.private_bath_toilet))}
      ${detailSubhead("🧴 アメニティ一覧")}
      ${PB_AMENITIES.map((label, i) => detailRow(i === 0 ? "🧴 ｼｬﾝﾌﾟｰ・ｺﾝﾃﾞｨｼｮﾅｰ" : label, i === 0 ? shampooChipHtml(am[label]) : triChipHtml(am[label]))).join("")}
      <div class="detail-gap"></div>
      ${item.private_bath_note ? detailRow("📝 その他 特記事項", escapeHtml(item.private_bath_note)) : ""}${noteImgs(item, "private_bath_note")}
    `;
  }

  // ---------- 温泉の色・匂い・感触：1人1票 ----------
  const SPRING_VALUE_RENAMES = {"青色（青白色・青みがかった色）": "青色・青白色", "緑色（緑がかった色）": "緑色・緑白色", "磯の香り（海藻臭）": "磯の香り・海藻臭", "塩素臭（カルキ臭）": "塩素・カルキ臭", "草の臭い（モール臭）": "草・モール臭", "薬品臭（消毒臭）": "薬品・消毒臭", "油臭（石油・アブラ臭）": "石油・アブラ臭", "とろみがある": "とろみあり"};
  const normSpringVal = (v) => SPRING_VALUE_RENAMES[v] || v;
  const legacySpringNames = (v) => Object.keys(SPRING_VALUE_RENAMES).filter((k) => SPRING_VALUE_RENAMES[k] === v);
  const SPRING_KINDS = {
    color: { name: "springColor", label: "💧 温泉の色", legacy: "spring_color" },
    smell: { name: "springSmell", label: "👃 温泉の匂い", legacy: "spring_smell" },
    texture: { name: "springTexture", label: "🫧 温泉の肌触り", legacy: "spring_texture" }
  };
  const springVoteCache = {};
  let myVotesLoadedFor = null;
  let myVoteValues = { color: [], smell: [], texture: [] };

  const TEXTURE_SINGLE = ["とろみあり", "やわらかい", "刺激がある"];
  function renderSpringVoteRows(item, votes) {
    return Object.entries(SPRING_KINDS).map(([kind, cfg]) => {
      const list = votes && votes[kind];
      const badge = (v) => `<span class="badge vote-badge">${escapeHtml(v.value)}　${v.count}人</span>`;
      let html;
      if (list && list.length && kind !== "texture") {
        // 色・匂い：1行に2項目ずつ
        const lines = [];
        for (let k = 0; k < list.length; k += 2) lines.push(list.slice(k, k + 2));
        html = `<div class="vote-lines">${lines.map((l) => `<div class="vote-line">${l.map(badge).join("")}</div>`).join("")}</div>`;
      } else if (list && list.length && kind === "texture") {
        // 1行に2項目ずつ。「とろみあり」「やわらかい」「刺激がある」は1行に1つずつ、最後にまとめる
        const normal = list.filter((v) => !TEXTURE_SINGLE.includes(v.value));
        const singles = TEXTURE_SINGLE.map((s) => list.find((v) => v.value === s)).filter(Boolean);
        const lines = [];
        for (let k = 0; k < normal.length; k += 2) lines.push(normal.slice(k, k + 2));
        singles.forEach((v) => lines.push([v]));
        html = `<div class="vote-lines">${lines.map((l) => `<div class="vote-line">${l.map(badge).join("")}</div>`).join("")}</div>`;
      } else if (list && list.length) {
        html = `<div class="detail-tags">${list.map(badge).join("")}</div>`;
      } else {
        html = detailTags(Array.isArray(item[cfg.legacy]) ? item[cfg.legacy].map(normSpringVal) : item[cfg.legacy]);
      }
      return detailRow(cfg.label, html, list && list.length ? "vote-row" : "");
    }).join("");
  }

  function aggregateVotes(rows) {
    const out = { color: [], smell: [], texture: [] };
    const maps = { color: new Map(), smell: new Map(), texture: new Map() };
    (rows || []).forEach((r) => {
      const m = maps[r.kind];
      if (m) m.set(r.value, (m.get(r.value) || 0) + 1);
    });
    Object.keys(out).forEach((k) => {
      out[k] = [...maps[k].entries()].map(([value, count]) => ({ value, count })).sort((x, y) => y.count - x.count || x.value.localeCompare(y.value, "ja"));
    });
    return out;
  }

  async function hydrateSpringVotes(item) {
    if (!supabaseClient || !item || item.id == null) return;
    const id = String(item.id);
    try {
      const { data, error } = await supabaseClient.from("onsen_spring_votes").select("kind, value").eq("onsen_id", id).limit(5000);
      if (error) throw error;
      springVoteCache[id] = aggregateVotes((data || []).map((r) => ({ ...r, value: normSpringVal(r.value) })));
      const box = document.getElementById("springVoteRows");
      if (box && box.dataset.onsenId === id) {
        box.innerHTML = renderSpringVoteRows(item, springVoteCache[id]);
      }
    } catch (error) {
      console.warn("温泉の色・匂い・感触の投票を取得できませんでした:", error);
    }
  }

  // mine[kind] は自分が選んだ値の配列（複数選択）
  function setSpringVoteRadios(mine) {
    Object.entries(SPRING_KINDS).forEach(([kind, cfg]) => {
      const boxes = [...document.querySelectorAll(`input[name="${cfg.name}"]`)];
      const vals = mine && Array.isArray(mine[kind]) ? mine[kind] : [];
      const known = new Set(boxes.filter((r) => r.value && r.value !== "__other").map((r) => r.value));
      boxes.forEach((r) => { r.checked = r.value !== "__other" && vals.includes(r.value); });
      const otherVals = vals.filter((v) => !known.has(v));
      const otherBox = $(`${cfg.name}OtherCheck`);
      if (otherBox) otherBox.checked = otherVals.length > 0;
      setValue(`${cfg.name}Other`, otherVals.join("、"));
      $(`${cfg.name}Other`)?.classList.toggle("hidden", !(otherBox && otherBox.checked));
    });
  }

  function collectSpringVotes() {
    const out = {};
    Object.entries(SPRING_KINDS).forEach(([kind, cfg]) => {
      const vals = [];
      document.querySelectorAll(`input[name="${cfg.name}"]:checked`).forEach((el) => {
        if (el.value === "__other") {
          // 「その他」は「、」区切りで複数入力できる（1つ30文字まで）
          String(value(`${cfg.name}Other`) || "").split(/[、,，\n]/).map((x) => x.trim().slice(0, 30)).filter(Boolean).forEach((x) => vals.push(x));
        } else if (el.value) vals.push(el.value);
      });
      out[kind] = [...new Set(vals)];
    });
    return out;
  }

  async function loadMySpringVotes(onsenId) {
    myVotesLoadedFor = null;
    myVoteValues = { color: [], smell: [], texture: [] };
    setSpringVoteRadios({});
    if (!supabaseClient || !currentUser || onsenId == null) return;
    try {
      const { data, error } = await supabaseClient.from("onsen_spring_votes").select("kind, value").eq("onsen_id", String(onsenId)).eq("user_id", currentUser.id);
      if (error) throw error;
      const mine = { color: [], smell: [], texture: [] };
      (data || []).forEach((r) => { if (mine[r.kind]) mine[r.kind].push(normSpringVal(r.value)); });
      myVoteValues = mine;
      setSpringVoteRadios(mine);
      myVotesLoadedFor = String(onsenId);
    } catch (error) {
      console.warn("自分の投票を取得できませんでした:", error);
    }
  }

  async function saveSpringVotes(onsenId, votes) {
    if (!supabaseClient || !currentUser || onsenId == null || String(onsenId).startsWith("local-")) return;
    const id = String(onsenId);
    try {
      for (const [kind, list] of Object.entries(votes)) {
        const wanted = Array.isArray(list) ? list : (list ? [list] : []);
        // 選び直したときに前の回答を外す（1人1投稿＝自分の回答は常に最新の1セット）
        if (myVotesLoadedFor === id) {
          for (const old of (myVoteValues[kind] || []).filter((x) => !wanted.includes(x))) {
            const { error } = await supabaseClient.from("onsen_spring_votes").delete().eq("onsen_id", id).eq("user_id", currentUser.id).eq("kind", kind).in("value", [old, ...legacySpringNames(old)]);
            if (error) throw error;
          }
          // 以前の名前（例：「青色（青白色・青みがかった色）」）で保存された自分の票は、新しい名前に置き換える
          const legacyAll = [...new Set([...wanted, ...(myVoteValues[kind] || [])].flatMap(legacySpringNames))];
          if (legacyAll.length) {
            const { error } = await supabaseClient.from("onsen_spring_votes").delete().eq("onsen_id", id).eq("user_id", currentUser.id).eq("kind", kind).in("value", legacyAll);
            if (error) throw error;
          }
        }
        for (const v of wanted) {
          const { error } = await supabaseClient.from("onsen_spring_votes").upsert(
            { onsen_id: id, user_id: currentUser.id, kind, value: v, updated_at: new Date().toISOString() },
            { onConflict: "onsen_id,user_id,kind,value" }
          );
          if (error) throw error;
        }
        myVoteValues[kind] = [...wanted];
      }
      delete springVoteCache[id];
    } catch (error) {
      console.error("投票の保存に失敗:", error);
      alert(`温泉の色・匂い・感触の投票を保存できませんでした：${error.message || "不明なエラー"}`);
    }
  }

  // サウナマット：旧データ（設置場所と利用方法が1つにまとまっていた分）を、設置場所／利用方法に振り分ける
  const MAT_USAGE_VALUES = ["自由に利用可能", "持参可能", "水洗い場所あり", "消毒スプレーあり"];
  function splitSaunaMat(placement, usage) {
    const p = Array.isArray(placement) ? placement : [];
    const u = Array.isArray(usage) ? usage : [];
    const REMOVED = ["個人用貸し出し", "持参必要"]; // 選択肢から削除した古い値は表示しない
    return {
      place: p.filter((v) => !MAT_USAGE_VALUES.includes(v)),
      usage: [...new Set([...u, ...p.filter((v) => MAT_USAGE_VALUES.includes(v))])].filter((v) => !REMOVED.includes(v))
    };
  }

  // 営業時間の右側：「曜日／何時〜何時／（最終受付：何時）」の区切りでだけ折り返す
  function hoursValueWrap(v) {
    return String(v).split("　").filter(Boolean).map((tok) => {
      const m = /^(.*?)（最終受付([^）]*)）$/.exec(tok);
      const parts = m ? [m[1], `（最終受付${"  "}${m[2]}）`] : [tok];
      return parts.filter(Boolean).map((p) => `<span class="nb${p.endsWith("）") ? " pe" : ""}">${p}</span>`).join(" ");
    }).join(" ");
  }
  function detailRowFromText(html, extraClass = "") {
    const i = html.indexOf("：");
    if (i < 0) return detailRow(html, "", extraClass);
    const val = html.slice(i + 1);
    return detailRow(html.slice(0, i), extraClass.includes("hours-d") ? hoursValueWrap(val) : val, extraClass);
  }

  // ととのい椅子など：「あり」のバッジの右側に脚数を、縦にそろえて表示する
  function chairRow(label, v, count) {
    const cnt = v === "あり" && count != null && count !== "" ? `${count}脚${Number(count) >= 20 ? "以上" : ""}` : "";
    return detailRow(label, `<span class="chair-val">${triChipHtml(v)}<span class="chair-cnt">${escapeHtml(cnt)}</span></span>`);
  }
  const AROMA_TYPES = ["ラベンダー","ユーカリ","ミント（ペパーミント）","レモン","オレンジ","グレープフルーツ","ベルガモット","ヒノキ","ヒバ","ゆず","白樺（バーチ）","ローズマリー","ティーツリー","ゼラニウム","ローズ","シダーウッド","森林系ブレンド","ハーブ系ブレンド"];
  const ROOF_NORM = { "全設置あり": "全設置", "なし": "設置なし" };
  const splitAroma = (v) => (Array.isArray(v) ? v : String(v || "").split("、")).map((x) => String(x).trim()).filter(Boolean);
  // 1行に2項目ずつ並べるタグ
  function detailTags2(list, wideLen = 0, opts = {}) {
    if (!Array.isArray(list) || !list.length) return "";
    const wideSet = ["フィンランド式サウナ（ロウリュ）", "施錠なし（カゴ・棚）", ...(opts.wide || [])];
    let wide = list.map((v) => opts.all || wideSet.includes(v) || (wideLen && String(v).length >= wideLen));
    // 指定された2項目が両方あるときは、まとめて1行（右詰め）にする
    const pair = opts.pair && opts.pair.every((p) => list.includes(p)) ? opts.pair : null;
    if (pair) { list = [...list.filter((v) => !pair.includes(v)), ...pair]; wide = list.map((v, i) => i >= list.length - 2 ? false : (wideSet.includes(v) || (wideLen && String(v).length >= wideLen))); }
    // 1行に1個だけ残るバッジは、右列に寄せて他とそろえる
    const solo = list.map(() => false);
    let col = 0;
    // 先頭に2項目分の幅を確保するため、ペアの手前で列をそろえる
    wide.forEach((w, i) => {
      if (pair && i === list.length - 2 && col === 1) solo[i - 1] = true, col = 0;
      if (w) { if (col === 1) solo[i - 1] = true; col = 0; }
      else col = (col + 1) % 2;
    });
    if (col === 1) solo[list.length - 1] = true;
    return `<div class="detail-tags tags-2">${list.map((v, i) => `<span class="badge${opts.map && opts.map(v).cls ? " " + opts.map(v).cls : ""}${wide[i] ? " badge-wide" : ""}${solo[i] ? " badge-solo" : ""}${pair && i >= list.length - 2 ? " badge-pair" : ""}${opts.nowrap ? " badge-nw" : ""}${opts.cls ? " " + opts.cls : ""}">${escapeHtml((opts.map && opts.map(v).text) || v)}</span>`).join("")}</div>`;
  }
  function detailTags(list, cls = "") {
    if (!Array.isArray(list) || !list.length) return "";
    return `
      <div class="detail-tags">
        ${list.map((v) => `<span class="badge${v === "特になし" ? " badge-gray" : ""}${cls === "loc" ? " " + ({ "屋内": "b-lime", "屋外": "b-sky", "両方設置": "b-pink" }[v] || "") : cls ? " " + cls : ""}">${escapeHtml(v)}</span>`).join("")}
      </div>
    `;
  }

  function detailSubhead(title) {
    return `<h4 class="detail-subhead">${escapeHtml(title)}</h4>`;
  }

  function renderFeeList(fees, asRows) {
    if (!Array.isArray(fees) || !fees.length) {
      return `<p class="detail-note-tight">情報がありません。</p>`;
    }
    if (asRows) {
      return fees
        .map((f) => detailRow(feeKindHtml(f.category || "", f.kind), f.amount != null ? `${escapeHtml(String(f.amount))}円` : "料金不明", `rental-d${feeKindClass(f.kind)}`))
        .join("");
    }

    return `
      <ul class="rental-list">
        ${fees
          .map((f) => `<li>${escapeHtml(f.category)}：${f.amount != null ? `${f.amount}円` : "料金不明"}</li>`)
          .join("")}
      </ul>
    `;
  }

  function renderTicketFeeList(fees) {
    if (!Array.isArray(fees) || !fees.length) {
      return `<p class="detail-note-tight">情報がありません。</p>`;
    }
    return fees
      .map((f) => detailRow(feeKindHtml(f.category || "", f.kind), `${f.sheets != null ? `${escapeHtml(String(f.sheets))}枚つづり` : ""}${f.price != null ? `　${escapeHtml(String(f.price))}円` : ""}`.trim(), `fee-ticket${feeKindClass(f.kind)}`))
      .join("");
    return `
      <ul class="rental-list">
        ${fees
          .map(
            (f) =>
              `<li>${escapeHtml(f.category)}：${f.sheets != null ? `${f.sheets}枚つづり` : ""}${f.price != null ? `　${f.price}円` : ""}</li>`
          )
          .join("")}
      </ul>
    `;
  }

  function renderBenefitList(items, asRows) {
    if (!Array.isArray(items) || !items.length) {
      return `<p class="detail-note-tight">情報がありません。</p>`;
    }
    if (asRows) {
      return items.map((it) => it.yen
        ? detailRow(escapeHtml(it.service || "対象サービス不明"), escapeHtml(/^\d+$/.test(String(it.content || "").trim()) ? `${it.content}円` : (it.content || "")), /^\d+$/.test(String(it.content || "").trim()) ? "rental-d" : "")
        : detailRow(escapeHtml(it.service || "対象サービス不明"), escapeHtml(it.content || ""), "stack")).join("");
    }
    return `
      <ul class="rental-list">
        ${items
          .map((it) => `<li>${escapeHtml(it.service || "対象サービス不明")}：${escapeHtml(it.content || "")}</li>`)
          .join("")}
      </ul>
    `;
  }

  const BUSINESS_TYPE_STYLES = {
    "日帰り温泉": { emoji: "♨️", bg: "#d64545", color: "#fff" },
    "銭湯・公衆浴場": { emoji: "♨️", bg: "#8b5e3c", color: "#fff" },
    "スーパー銭湯": { emoji: "♨️", bg: "#e8c300", color: "#4a3b00" },
    "温泉旅館": { emoji: "🛌", bg: "#7c5cbf", color: "#fff" },
    "ホテル": { emoji: "🏨", bg: "#7c5cbf", color: "#fff" },
    "サウナ施設": { emoji: "🧖‍♀️", bg: "#e0761f", color: "#fff" },
    "スパ施設": { emoji: "💆‍♀️", bg: "#6b8e23", color: "#fff" },
    "プール施設": { emoji: "🏊", bg: "#3b6fd6", color: "#fff" },
    "アウトドア施設": { emoji: "🏕", bg: "#3f9142", color: "#fff" },
    "スポーツジム": { emoji: "🏃‍♀️", bg: "#4fb3d9", color: "#fff" },
    "複合施設": { emoji: "🎡", bg: "#e0629c", color: "#fff" },
    "その他": { emoji: "🏢", bg: "#ffffff", color: "#4a3b00", border: "1px solid #e1dcd7" }
  };

  // 業態の表示名の上書き（保存される値はそのままで、表示テキストだけ変える）
  const BUSINESS_TYPE_DISPLAY_LABELS = {
    "その他": "その他の施設"
  };

  function businessTypeDisplayLabel(businessType) {
    return BUSINESS_TYPE_DISPLAY_LABELS[businessType] || businessType;
  }

  function renderBusinessTypeBadge(businessType) {
    if (!businessType) {
      return `<p class="detail-note-tight">情報がありません。</p>`;
    }

    const style = BUSINESS_TYPE_STYLES[businessType] || {
      emoji: "🏳️",
      bg: "#8a968f",
      color: "#fff"
    };

    return `
      <p class="detail-note-tight">
        <span class="type-badge" style="background:${style.bg};color:${style.color}${style.border ? `;border:${style.border}` : ""}">
          ${style.emoji} ${escapeHtml(businessTypeDisplayLabel(businessType))}
        </span>
      </p>
    `;
  }

  // ---------------------------------------------------------
  // 日本の祝日判定（内閣府の祝日ルールに基づく簡易計算）
  // ---------------------------------------------------------

  function nthMondayOfMonth(year, month, n) {
    let count = 0;
    for (let day = 1; day <= 31; day++) {
      const d = new Date(year, month - 1, day);
      if (d.getMonth() !== month - 1) break;
      if (d.getDay() === 1) {
        count += 1;
        if (count === n) return day;
      }
    }
    return null;
  }

  function vernalEquinoxDay(year) {
    return Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  }

  function autumnalEquinoxDay(year) {
    return Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
  }

  function getJapaneseHolidaySet(year) {
    const set = new Set();
    const add = (m, d) => d && set.add(`${m}-${d}`);
    add(1, 1);
    add(1, nthMondayOfMonth(year, 1, 2));
    add(2, 11);
    add(2, 23);
    add(3, vernalEquinoxDay(year));
    add(4, 29);
    add(5, 3);
    add(5, 4);
    add(5, 5);
    add(7, nthMondayOfMonth(year, 7, 3));
    add(8, 11);
    add(9, nthMondayOfMonth(year, 9, 3));
    add(9, autumnalEquinoxDay(year));
    add(10, nthMondayOfMonth(year, 10, 2));
    add(11, 3);
    add(11, 23);
    return set;
  }

  function isJapaneseHoliday(date) {
    const holidays = getJapaneseHolidaySet(date.getFullYear());
    const key = `${date.getMonth() + 1}-${date.getDate()}`;
    if (holidays.has(key)) return true;

    // 振替休日：日曜が祝日だった場合、翌月曜も休日になる
    if (date.getDay() === 1) {
      const yesterday = new Date(date);
      yesterday.setDate(date.getDate() - 1);
      if (
        yesterday.getDay() === 0 &&
        getJapaneseHolidaySet(yesterday.getFullYear()).has(
          `${yesterday.getMonth() + 1}-${yesterday.getDate()}`
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function getClosedDayTags(item) {
    const tags = [];
    if (Array.isArray(item.closed_days)) {
      item.closed_days.forEach((d) => {
        tags.push(["日", "月", "火", "水", "木", "金", "土"].includes(d) ? `${d}曜日` : d);
      });
    }
    if (Array.isArray(item.closed_nth_weeks) && item.closed_nth_weeks.length && item.closed_nth_weekday) {
      tags.push(`毎月${item.closed_nth_weeks.join("・")}${item.closed_nth_weekday}曜日`);
    }
    if (item.closed_monthly_dates) {
      tags.push(`毎月${item.closed_monthly_dates}`);
    }
    if (item.closed_irregular) tags.push("不定休");
    if (item.closed_calendar_based) tags.push("営業カレンダーによる");
    if (item.is_temp_closed) tags.push("臨時休業中");
    if (item.is_closed) tags.push("閉鎖済み");
    return tags;
  }

  function getOpenStatus(item) {
    // 将来的なフラグ（閉鎖・臨時休業）に対応
    if (item.is_closed) {
      return { label: "閉鎖中", className: "status-closed-permanently" };
    }
    if (item.is_temp_closed) {
      return { label: "臨時休業中", className: "status-temp-closed" };
    }

    const weekdayChars = ["日", "月", "火", "水", "木", "金", "土"];
    const now = new Date();
    const todayChar = weekdayChars[now.getDay()];
    const todayIsHoliday = isJapaneseHoliday(now);
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const yesterdayChar = weekdayChars[yesterday.getDay()];
    const yesterdayWasHoliday = isJapaneseHoliday(yesterday);

    const todayNormallyClosed =
      Array.isArray(item.closed_days) && item.closed_days.includes(todayChar);
    const holidayRule = item.closed_holiday_rule;

    // 「祝日の場合は翌営業日が定休」：昨日が定休日と重なる祝日だった場合、今日を定休日にする
    if (
      holidayRule === "祝日の場合は翌営業日が定休" &&
      yesterdayWasHoliday &&
      Array.isArray(item.closed_days) &&
      item.closed_days.includes(yesterdayChar)
    ) {
      return { label: "定休日", className: "status-holiday" };
    }

    // 定休日の曜日が祝日と重なった場合の特別ルール（今日はいつも通り営業）
    const holidayOverridesClosure =
      todayIsHoliday &&
      todayNormallyClosed &&
      (holidayRule === "祝日は営業" || holidayRule === "祝日の場合は翌営業日が定休");

    // 定休日（曜日の複数選択）に今日が含まれていれば定休日と判定
    if (todayNormallyClosed && !holidayOverridesClosure) {
      return { label: "定休日", className: "status-holiday" };
    }
    if (todayIsHoliday && Array.isArray(item.closed_days) && item.closed_days.includes("祝日")) {
      return { label: "定休日", className: "status-holiday" };
    }

    if (item.is_24_hours) {
      return { label: "現在 営業中", className: "status-open" };
    }

    // 今日が祝日で「祝日」の営業時間が設定されていればそちらを優先し、
    // 次に「曜日によって異なる営業時間」、どちらもなければ通常の営業時間を使う
    const overrides = hoursSectionEnabled(item, "weekday") ? item.weekday_hours_overrides || {} : {};
    // 「毎月第◯曜日だけ」の指定（nth）がある曜日は、今日がその週に当たる時だけ使う（最終＝-1）
    const nthOk = (entry) => {
      if (!entry) return false;
      if (!Array.isArray(entry.nth) || !entry.nth.length) return true;
      const day = now.getDate();
      const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      const wk = Math.ceil(day / 7);
      return entry.nth.some((n) => Number(n) === wk || (Number(n) === -1 && day + 7 > dim));
    };
    const todayOverride = (todayIsHoliday && overrides["祝"]) || (nthOk(overrides[todayChar]) ? overrides[todayChar] : undefined);
    const effectiveOpenTime = todayOverride?.open || item.open_time;
    const effectiveCloseTime = todayOverride?.close || item.close_time;
    const effectiveLastEntry = todayOverride?.lastEntry || item.last_entry;

    const toMinutes = (t) => {
      if (!t) return null;
      // 「翌02:00」は日付をまたぐ終了時間。時刻そのものは 2:00 として扱い、
      // 開始より前の時刻なら「日をまたぐ営業」として判定される
      const [h, m] = String(t).replace(/^翌/, "").split(":").map(Number);
      if (Number.isNaN(h) || Number.isNaN(m)) return null;
      return h * 60 + m;
    };

    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    // 対象曜日（未選択なら毎日）に今日が含まれているか判定（祝日指定にも対応）
    const daysMatchToday = (days) =>
      !Array.isArray(days) ||
      !days.length ||
      days.includes(todayChar) ||
      (todayIsHoliday && days.includes("祝"));

    // 通常営業時間・曜日別営業時間・宿泊者限定・朝風呂・その他の営業時間、
    // すべての時間帯を候補として、現在時刻がどこに当てはまるか調べる
    const additionalWindows = (parentDays, list) =>
      Array.isArray(list)
        ? list
            .filter((w) => daysMatchToday(Array.isArray(w.days) && w.days.length ? w.days : parentDays))
            .map((w) => ({ open: w.open, close: w.close, lastEntry: w.lastEntry }))
        : [];

    const candidateWindows = [
      { open: effectiveOpenTime, close: effectiveCloseTime, lastEntry: effectiveLastEntry, isMain: true },
      hoursSectionEnabled(item, "overnight") && daysMatchToday(item.overnight_days)
        ? { open: item.overnight_open_time, close: item.overnight_close_time, lastEntry: item.overnight_last_entry }
        : null,
      ...(hoursSectionEnabled(item, "overnight") ? additionalWindows(item.overnight_days, item.overnight_additional_hours) : []),
      hoursSectionEnabled(item, "morning") && daysMatchToday(item.morning_bath_days)
        ? { open: item.morning_bath_open_time, close: item.morning_bath_close_time, lastEntry: item.morning_bath_last_entry }
        : null,
      ...(hoursSectionEnabled(item, "morning") ? additionalWindows(item.morning_bath_days, item.morning_bath_additional_hours) : []),
      hoursSectionEnabled(item, "other") && daysMatchToday(item.other_hours_days)
        ? { open: item.other_hours_open_time, close: item.other_hours_close_time, lastEntry: item.other_hours_last_entry }
        : null,
      ...(hoursSectionEnabled(item, "other") ? additionalWindows(item.other_hours_days, item.other_hours_additional_hours) : [])
    ].filter((w) => w && w.open && w.close);

    if (!candidateWindows.length) return null;

    // 1つの時間帯について「営業中か」「最終受付を過ぎているか」を判定
    function evaluateWindow(w) {
      const openMinutes = toMinutes(w.open);
      const closeMinutes = toMinutes(w.close);
      if (openMinutes == null || closeMinutes == null) return { isOpen: false, pastLastEntry: false };

      const crossesMidnight = closeMinutes <= openMinutes;
      const isOpen = crossesMidnight
        ? nowMinutes >= openMinutes || nowMinutes < closeMinutes
        : nowMinutes >= openMinutes && nowMinutes < closeMinutes;

      if (!isOpen) return { isOpen: false, pastLastEntry: false };

      const lastEntryMinutes = toMinutes(w.lastEntry);
      if (lastEntryMinutes == null) return { isOpen: true, pastLastEntry: false };

      let pastLastEntry;
      if (!crossesMidnight) {
        pastLastEntry = nowMinutes >= lastEntryMinutes;
      } else if (lastEntryMinutes >= openMinutes) {
        // 最終受付も日をまたぐ営業時間の「前半」側にある場合
        pastLastEntry = nowMinutes >= lastEntryMinutes || nowMinutes < closeMinutes && nowMinutes < openMinutes;
      } else {
        // 最終受付が日をまたいだ後（当日側）にある場合
        pastLastEntry = nowMinutes >= lastEntryMinutes && nowMinutes < closeMinutes;
      }
      return { isOpen: true, pastLastEntry };
    }

    // 通常の営業時間の中にある「休止時間」（例：清掃で13:00〜14:00は入浴不可）の間は、通常の営業時間を営業中とみなさない
    const pauseStart = toMinutes(item.pause_start_time);
    const pauseEnd = toMinutes(item.pause_end_time);
    const inPauseNow =
      pauseStart != null && pauseEnd != null && pauseStart !== pauseEnd &&
      (pauseEnd > pauseStart
        ? nowMinutes >= pauseStart && nowMinutes < pauseEnd
        : nowMinutes >= pauseStart || nowMinutes < pauseEnd);

    const evaluated = candidateWindows.map((w) => {
      const r = evaluateWindow(w);
      if (w.isMain && inPauseNow && r.isOpen) return { isOpen: false, pastLastEntry: false, paused: true };
      return r;
    });
    const anyOpen = evaluated.some((r) => r.isOpen);

    if (!anyOpen) {
      if (evaluated.some((r) => r.paused)) {
        return { label: "休止中", className: "status-closed-hours" };
      }
      return { label: "営業時間外", className: "status-closed-hours" };
    }

    // 現在営業中の時間帯が1つでも「まだ最終受付前」なら通常の営業中表示にする
    const anyOpenBeforeLastEntry = evaluated.some((r) => r.isOpen && !r.pastLastEntry);

    if (!anyOpenBeforeLastEntry) {
      return { label: "最終受付終了", className: "status-last-entry-over" };
    }

    return { label: "現在 営業中", className: "status-open" };
  }

  function renderDetailHTML(item) {
    const shoeSame = ["count", "type", "key_type", "fee", "note"].every((key) => JSON.stringify(item[`shoebox_${key}_male`] ?? null) === JSON.stringify(item[`shoebox_${key}_female`] ?? null));
    const place = [item.prefecture, item.area]
      .filter(Boolean)
      .join(" ");

    const hours = item.is_24_hours
      ? "24時間営業"
      : item.open_time || item.close_time
      ? `${ft(item.open_time) || ""}${item.open_time || item.close_time ? " 〜 " : ""}${ft(item.close_time) || ""}`
      : "";

    const links = [
      item.website ? { label: "公式サイト", url: item.website } : null,
      item.instagram ? { label: "Instagram", url: item.instagram } : null,
      item.twitter ? { label: "X（旧Twitter）", url: item.twitter } : null,
      item.facebook ? { label: "Facebook", url: item.facebook } : null
    ].filter(Boolean);

    const status = getOpenStatus(item);

    const detailDestination =
      item.lat != null && item.lng != null ? `${item.lat},${item.lng}` : item.address || item.name;
    const detailDirectionsUrl = detailDestination
      ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(detailDestination)}`
      : null;

    return `
      <div class="detail-toolbar">
        <div class="detail-toolbar-row">
          <button type="button" id="detailBack" class="detail-back">← 一覧に戻る</button>
          <div class="detail-toolbar-right">
            <button type="button" id="detailShare" class="detail-action">↗️ 共有する</button>
            <button type="button" id="detailReport" class="detail-action">⚠️ 報告する</button>
          </div>
        </div>
        <div class="detail-toolbar-actions">
          <button type="button" id="detailEdit" class="detail-action">✏️ 情報を編集する</button>
          <button type="button" id="detailEasyRate" class="detail-action detail-action-easy">✨ かんたん評価</button>
          ${
            detailDirectionsUrl
              ? `<a href="${escapeHtml(detailDirectionsUrl)}" target="_blank" rel="noopener" class="detail-action detail-action-route detail-action-push-right" data-onsen-id="${escapeHtml(String(item.id))}" data-onsen-name="${escapeHtml(item.name || "")}">🚗 経路を確認する</a>`
              : ""
          }
        </div>
      </div>
      <div class="detail-sticky-bar" id="detailStickyBar" aria-hidden="true">
        ${place ? `<span class="dsb-place">📍${escapeHtml(place)}</span>` : ""}
        <span class="dsb-name" data-len="${(item.name || "名称未設定").length > 18 ? 3 : (item.name || "名称未設定").length > 12 ? 2 : 1}">${escapeHtml(item.name || "名称未設定")}</span>
        ${status ? `<span class="status-badge ${status.className}">${escapeHtml(status.label)}</span>` : ""}
      </div>
      <div class="detail-hero-photo hidden" id="detailHeroPhoto"></div>
      <div class="detail-heading-block">
        ${place ? `<p class="detail-location">📍 ${escapeHtml(place)}</p>` : ""}
        <h2>${escapeHtml(item.name || "名称未設定")}</h2>
        ${status ? `<span class="status-badge ${status.className}">${escapeHtml(status.label)}</span>` : ""}
        ${
          item.last_visit_date || item.last_info_check_date
            ? `<p class="detail-visit-dates">🗓 最終訪問日：${escapeHtml(formatJaDate(item.last_visit_date) || "未記録")}</p><p class="detail-visit-dates">🕒 最終情報確認日：${escapeHtml(formatJaDate(item.last_info_check_date) || "未記録")}</p>`
            : ""
        }
      </div>
      <div class="tab-bar" id="detailTabBar">
        <button type="button" class="tab-btn" data-tab-target="basic">基本情報</button>
        <button type="button" class="tab-btn" data-tab-target="price">料金・決済方法</button>
        <button type="button" class="tab-btn" data-tab-target="onsen">温泉情報</button>
        <button type="button" class="tab-btn" data-tab-target="facility-male">🚹 男性 浴場情報</button>
        <button type="button" class="tab-btn" data-tab-target="facility-female">🚺 女性 浴場情報</button>
        <button type="button" class="tab-btn" data-tab-target="sauna-male">🚹 男性 サウナ関連</button>
        <button type="button" class="tab-btn" data-tab-target="sauna-female">🚺 女性 サウナ関連</button>
        <button type="button" class="tab-btn" data-tab-target="amenity-male">🚹 男性 シャワー・アメニティ</button>
        <button type="button" class="tab-btn" data-tab-target="amenity-female">🚺 女性 シャワー・アメニティ</button>
        <button type="button" class="tab-btn" data-tab-target="locker-male">🚹 男性 ロッカー・靴箱</button>
        <button type="button" class="tab-btn" data-tab-target="locker-female">🚺 女性 ロッカー・靴箱</button>
        <button type="button" class="tab-btn" data-tab-target="private">👨‍👩‍👦 家族・貸切風呂</button>
        <button type="button" class="tab-btn" data-tab-target="toilet">トイレ・バリアフリー</button>
        <button type="button" class="tab-btn" data-tab-target="dining">お食事処・売店・自動販売機</button>
        <button type="button" class="tab-btn" data-tab-target="rest-massage">休憩スペース・マッサージ</button>
        <button type="button" class="tab-btn" data-tab-target="rental-misc">レンタルスペース・その他の施設</button>
        <button type="button" class="tab-btn" data-tab-target="parking">駐車場</button>
        <button type="button" class="tab-btn" data-tab-target="user">ユーザー情報</button>
      </div>
      <div class="detail-body">

        <!-- 基本情報（営業時間・料金・公式SNS・メモを含む） -->
        <section class="detail-section" data-tab="basic">
          <h3>🏷️ 基本情報</h3>

          ${detailRow("🏢 施設業態", item.business_type ? renderBusinessTypeBadge(item.business_type) : "")}
          ${detailRow("📝 利用条件", detailTags(item.usage))}

          ${detailSubhead("📍 住所")}
          <p class="detail-note">${item.address ? escapeHtml(item.address) : "情報がありません。"}</p>
          ${
            item.lat != null && item.lng != null
              ? `
                <div class="detail-mini-map">
                  <iframe src="https://www.google.com/maps?q=${encodeURIComponent(`${item.lat},${item.lng}`)}&z=16&output=embed" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="${escapeHtml(item.name || "地図")}"></iframe>
                  <a class="detail-mini-map-overlay" href="${item.google_maps_url ? escapeHtml(item.google_maps_url) : `https://www.google.com/maps?q=${encodeURIComponent(`${item.lat},${item.lng}`)}`}" target="_blank" rel="noopener" aria-label="Googleマップを開く">
                    <span class="detail-mini-map-hint">🗺 タップでGoogleマップを開く</span>
                  </a>
                </div>
              `
              : item.google_maps_url
                ? `<p class="detail-links"><a href="${escapeHtml(item.google_maps_url)}" target="_blank" rel="noopener">🗺 タップでGoogleマップを開く</a></p>`
                : ""
          }

          ${detailRow("🚉 最寄り駅", item.nearest_station ? escapeHtml(item.nearest_station) : "")}

          ${detailSubhead("🚶‍♀️ アクセス方法")}
          <p class="detail-note">${item.access_method ? escapeHtml(item.access_method) : "情報がありません。"}</p>

          ${detailRow("📞 電話番号", item.phone ? `<a class="detail-phone" href="tel:${escapeHtml(item.phone.replace(/[^0-9+]/g, ""))}">${escapeHtml(item.phone)}</a>` : "")}

          <div class="detail-gap"></div>

          ${detailSubhead("🕒 営業時間")}
          ${detailRow("営業時間", hours ? escapeHtml(hours) : "")}
          ${detailRow("最終受付", ft(item.last_entry) ? escapeHtml(ft(item.last_entry)) : "")}
          ${
            hoursSectionEnabled(item, "weekday") && item.weekday_hours_overrides && Object.keys(item.weekday_hours_overrides).length
              ? `${Object.entries(item.weekday_hours_overrides)
                  .map(([day, t]) => `🗓 ${escapeHtml(day === "祝" ? "祝日" : (Array.isArray(t.nth) && t.nth.length ? `毎月${[...t.nth].map(Number).sort((x, y) => (x === -1 ? 9 : x) - (y === -1 ? 9 : y)).map((n) => (n === -1 ? "最終" : `第${n}`)).join("・")}${day}曜日` : `${day}曜日`))}：${escapeHtml(ft(t.open) || "?")} 〜 ${escapeHtml(ft(t.close) || "?")}${t.lastEntry ? `（最終受付${escapeHtml(ft(t.lastEntry))}）` : ""}`)
                  .map((r) => detailRowFromText(r, "hours-d hours-w"))
                  .join("")}`
              : ""
          }
          ${pauseRangeText(item.pause_start_time, item.pause_end_time) ? detailRow("⏸ 休止時間", escapeHtml(pauseRangeText(item.pause_start_time, item.pause_end_time))) : ""}
          ${noteBlock(item, "hours_note")}
          ${(() => {
            // 曜日は後ろの（日曜）ではなく、時間の前に「日曜日　」の形で付ける
            const daysSuffix = (days) =>
              Array.isArray(days) && days.length
                ? `${sortDays(days).map((d) => (d === "祝" ? "祝日" : `${d}曜日`)).join("・")}　`
                : "";
            const lastEntrySuffix = (t) => (t ? `（最終受付${escapeHtml(ft(t))}）` : "");

            const additionalRows = (icon, label, parentDays, list) =>
              Array.isArray(list)
                ? list
                    .filter((w) => w.open || w.close)
                    .map((w) => {
                      const rowDays = Array.isArray(w.days) && w.days.length ? w.days : parentDays;
                      return `${icon} ${label}：${escapeHtml(daysSuffix(rowDays))}${escapeHtml(ft(w.open) || "?")} 〜 ${escapeHtml(ft(w.close) || "?")}${lastEntrySuffix(w.lastEntry)}`;
                    })
                : [];

            const rows = [
              ...(hoursSectionEnabled(item, "overnight") ? [
              item.overnight_open_time || item.overnight_close_time
                ? `🛌 宿泊者限定：${escapeHtml(daysSuffix(item.overnight_days))}${escapeHtml(ft(item.overnight_open_time) || "?")} 〜 ${escapeHtml(ft(item.overnight_close_time) || "?")}${lastEntrySuffix(item.overnight_last_entry)}`
                : null,
              ...additionalRows("🛌", "宿泊者限定", item.overnight_days, item.overnight_additional_hours)
              ] : []),
              ...(hoursSectionEnabled(item, "morning") ? [
              item.morning_bath_open_time || item.morning_bath_close_time
                ? `🌅 朝風呂：${escapeHtml(daysSuffix(item.morning_bath_days))}${escapeHtml(ft(item.morning_bath_open_time) || "?")} 〜 ${escapeHtml(ft(item.morning_bath_close_time) || "?")}${lastEntrySuffix(item.morning_bath_last_entry)}`
                : null,
              ...additionalRows("🌅", "朝風呂", item.morning_bath_days, item.morning_bath_additional_hours)
              ] : []),
              ...(hoursSectionEnabled(item, "other") ? [
              item.other_hours_open_time || item.other_hours_close_time
                ? `🕒 ${escapeHtml(item.other_hours_label || "その他の営業時間")}：${escapeHtml(daysSuffix(item.other_hours_days))}${escapeHtml(ft(item.other_hours_open_time) || "?")} 〜 ${escapeHtml(ft(item.other_hours_close_time) || "?")}${lastEntrySuffix(item.other_hours_last_entry)}`
                : null,
              ...additionalRows(
                "🕒",
                item.other_hours_label || "その他の営業時間",
                item.other_hours_days,
                item.other_hours_additional_hours
              )
              ] : [])
            ].filter(Boolean);

            return rows.map((r) => detailRowFromText(r, "hours-d")).join("");
          })()}

          ${detailSubhead("🗓 定休日")}
          ${(() => {
            const closedTags = getClosedDayTags(item);
            return detailRow("定休日", closedTags.length ? detailTags(closedTags) : "");
          })()}
          ${item.closed_days_note ? detailRow("📝 補足", escapeHtml(item.closed_days_note)) : ""}${noteImgs(item, "closed_days_note")}
          ${(() => {
            const md = (v) => { const m = String(v || "").match(/^(\d+)\/(\d+)$/); return m ? `${Number(m[1])}月${Number(m[2])}日` : ""; };
            const line = (label, st, s, e, short) => {
              const sh = short ? "短縮営業あり" : "";
              if (st === "なし") return detailRow(label, sh ? `定休日なし（${sh}）` : "定休日なし");
              if (st !== "あり") return sh ? detailRow(label, sh) : "";
              const a = md(s), b = md(e);
              const base = a && b ? `${a}\u00a0〜\u00a0${b}` : (a || b || "あり");
              return detailRow(label, sh ? `${base}（定休）＋${sh}` : base);
            };
            return line("🎑 お盆期間の定休日", item.closed_obon_status, item.closed_obon_start, item.closed_obon_end, item.closed_obon_short)
              + line("🎍 年末年始の定休日", item.closed_newyear_status, item.closed_newyear_start, item.closed_newyear_end, item.closed_newyear_short);
          })()}
          ${item.closed_holiday_rule ? detailRow("🎌 祝日", escapeHtml(item.closed_holiday_rule)) : ""}
          ${item.closed_day_pattern_note ? detailRow("🔁 定休日のパターン", escapeHtml(item.closed_day_pattern_note)) : ""}${noteImgs(item, "closed_day_pattern_note")}
          ${item.is_temp_closed && item.temp_closed_detail ? detailRow("🚧 臨時休業", escapeHtml(item.temp_closed_detail)) : ""}

          ${(() => {
            const bathPoint = item.bath_day_point_mult != null ? `毎月${item.bath_day_point_day != null ? item.bath_day_point_day : 26}日はポイント${item.bath_day_point_mult}倍` : "";
            if (!(item.notice_info || item.event_info || item.bath_day_event_info || bathPoint)) return "";
            return `
                ${detailSubhead("📢 お知らせ・イベント情報")}
                ${item.notice_info ? `<p class="field-title notice-hl">📢 施設からのお知らせ情報</p><p class="detail-note">${escapeHtml(item.notice_info)}</p>` : ""}
                ${item.event_info ? `<p class="field-title notice-hl notice-gap">📢 イベント情報・期間限定情報</p><p class="detail-note">${escapeHtml(item.event_info)}</p>` : ""}
                ${item.bath_day_event_info || bathPoint ? `<p class="field-title">♨️ お風呂の日イベント情報</p>${item.bath_day_event_info ? `<p class="detail-note">${escapeHtml(item.bath_day_event_info)}</p>` : ""}${bathPoint ? `<p class="detail-note">♨️ ${escapeHtml(bathPoint)}</p>` : ""}` : ""}
              `;
          })()}

          ${
            links.length
              ? `
                ${detailSubhead("📱 公式情報・SNS")}
                <div class="detail-links">
                  ${links
                    .map(
                      (l) =>
                        `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener">${escapeHtml(l.label)}</a>`
                    )
                    .join("")}
                </div>
              `
              : ""
          }

          <div class="detail-jump">
            <button type="button" class="secondary" data-jump-tab="user">⭐️ ユーザー評価・投稿写真はこちら</button>
          </div>

          ${
            item.note
              ? `
                ${detailSubhead("メモ・施設紹介")}
                <p class="detail-note">${escapeHtml(item.note)}</p>
              `
              : ""
          }${noteImgs(item, "note")}
        </section>

        <!-- 料金（入浴料・その他料金区分・決済方法など） -->
        <section class="detail-section" data-tab="price">
          <h3>💰 料金・決済方法</h3>

          ${detailSubhead("♨️ 入浴料")}
          ${renderFeeList(item.bath_fees, true)}

          <div class="detail-gap"></div>

          ${detailSubhead("🔁 回数券")}
          ${renderTicketFeeList(item.ticket_fees)}

          <div class="detail-gap"></div>

          ${detailSubhead("♿️ 障がい者料金")}
          ${renderFeeList(item.disability_fees, true)}
          ${noteBlock(item, "disability_fee_note")}

          <div class="detail-gap"></div>

          ${detailSubhead("👨‍👩‍👦 家族・貸切風呂料金")}
          ${renderFeeList(item.private_bath_fees, true)}
          <div class="detail-jump">
            <button type="button" class="secondary" data-jump-tab="private">👨‍👩‍👦 家族・貸切風呂の詳細はこちら</button>
          </div>

          <div class="detail-gap"></div>

          ${detailSubhead("✨️ 会員優待")}
          ${renderBenefitList(item.member_benefits, true)}

          <div class="detail-gap"></div>

          ${detailSubhead("🎫 優待券")}
          ${renderBenefitList(item.special_coupons, true)}

          ${renderRentalItemsDetail(item)}

          ${noteBlock(item, "discount_supplementary_note")}

          <div class="detail-gap"></div>

          ${detailSubhead("🧖‍♀️ その他料金区分")}
          ${renderFeeList(item.other_fees, true)}

          <div class="detail-gap"></div>

          ${detailRow("💳 購入方法", detailTags(item.purchase_method))}
          ${detailRow("👛 決済方法", detailTags2(item.payment, 0, { nowrap: true }), "pay-row")}

          <div class="detail-gap"></div>

          ${renderPointCardBox(item)}

          ${renderMembershipBox(item)}

          ${detailSubhead("⌚️ リストバンド決済")}
          <p class="detail-note-tight">${escapeHtml(item.wristband_payment || "不明")}</p>

          ${detailSubhead("🪙 両替機")}
          <p class="detail-note-tight">${escapeHtml(item.money_changer_status || "不明")}</p>
          ${item.money_changer_status === "あり" ? `<div class="detail-tags-right">${detailTags(item.money_changer_place) || ""}</div>` : ""}

          ${
            item.price_note
              ? `<div class="detail-gap"></div><p class="field-title">補足</p><p class="detail-note">${escapeHtml(item.price_note)}</p>`
              : ""
          }${noteImgs(item, "price_note")}
        </section>

        <!-- 施設情報（浴場・浴槽） -->
        <section class="detail-section" data-tab="facility-male">
          <h3>🚹 男性 浴場情報</h3>

          ${detailSubhead("♨️ 浴場・浴槽の形状")}
          ${detailTags(item.bath_shape_male) || `<p class="detail-note-tight">情報がありません。</p>`}

          ${detailSubhead("🛀 浴槽の機能・種類")}
          ${detailTags(item.bath_function_male) || `<p class="detail-note-tight">情報がありません。</p>`}

          <div class="detail-gap detail-gap-lg"></div>
          ${detailRow("♨️ 浴場の場所", detailTags(item.bath_location_male))}

          ${detailSubhead("🛀 浴場内の手すり")}
          <p class="detail-note-tight">${escapeHtml(item.bath_handrail_male || "不明")}</p>

          ${detailSubhead("🪣 洗面用具置き")}
          <p class="detail-note-tight">${escapeHtml(item.toiletry_shelf_male || "不明")}</p>

          ${detailSubhead("🌊 浴室内の壁画・装飾")}
          <p class="detail-note-tight">${escapeHtml(item.bath_mural_male || "不明")}</p>
          ${item.bath_mural_male === "あり" ? `
          <div class="fold-detail"><p class="fold-title">🌊 壁画・装飾の詳細</p>
            <p class="field-title">→ 装飾の種類</p>
            ${detailTags2(item.bath_mural_type_male, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
            <p class="field-title">→ 絵柄・モチーフ</p>
            ${detailTags2(item.bath_mural_motif_male, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
            <p class="field-title">→ 設置場所</p>
            ${detailTags2(item.bath_mural_place_male, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          </div>` : ""}

          ${detailSubhead("♨️ 浴場前室")}
          <p class="detail-note-tight">${escapeHtml(item.bath_anteroom_male || "不明")}</p>

          ${detailSubhead("🚰 浴場内・浴場前室に飲用可能な設備")}
          <p class="detail-note-tight">${escapeHtml(item.bath_drinking_water_male || "不明")}</p>

          ${detailSubhead("♨️ 浴場・浴槽内の期間限定イベント")}
          <p class="detail-note-tight">${escapeHtml(item.bath_event_male || "不明")}</p>
          ${item.bath_event_detail_male ? `<p class="detail-note">${escapeHtml(item.bath_event_detail_male)}</p>` : ""}

          ${detailSubhead("♨️ 浴槽内の小物（ゆず、あひる等）")}
          <p class="detail-note-tight">${escapeHtml(item.bath_toys_male || "不明")}</p>
          ${item.bath_toys_detail_male ? `<p class="detail-note">${escapeHtml(item.bath_toys_detail_male)}</p>` : ""}

          ${
            item.bath_note_male
              ? `${detailSubhead("♨️ その他 浴場・浴槽の補足事項")}<p class="detail-note">${escapeHtml(item.bath_note_male)}</p>`
              : ""
          }${noteImgs(item, "bath_note_male")}
        </section>
        <section class="detail-section" data-tab="facility-female">
          <h3>🚺 女性 浴場情報</h3>

          ${detailSubhead("♨️ 浴場・浴槽の形状")}
          ${detailTags(item.bath_shape_female) || `<p class="detail-note-tight">情報がありません。</p>`}

          ${detailSubhead("🛀 浴槽の機能・種類")}
          ${detailTags(item.bath_function_female) || `<p class="detail-note-tight">情報がありません。</p>`}

          <div class="detail-gap detail-gap-lg"></div>
          ${detailRow("♨️ 浴場の場所", detailTags(item.bath_location_female))}

          ${detailSubhead("🛀 浴場内の手すり")}
          <p class="detail-note-tight">${escapeHtml(item.bath_handrail_female || "不明")}</p>

          ${detailSubhead("🪣 洗面用具置き")}
          <p class="detail-note-tight">${escapeHtml(item.toiletry_shelf_female || "不明")}</p>

          ${detailSubhead("🌊 浴室内の壁画・装飾")}
          <p class="detail-note-tight">${escapeHtml(item.bath_mural_female || "不明")}</p>
          ${item.bath_mural_female === "あり" ? `
          <div class="fold-detail"><p class="fold-title">🌊 壁画・装飾の詳細</p>
            <p class="field-title">→ 装飾の種類</p>
            ${detailTags2(item.bath_mural_type_female, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
            <p class="field-title">→ 絵柄・モチーフ</p>
            ${detailTags2(item.bath_mural_motif_female, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
            <p class="field-title">→ 設置場所</p>
            ${detailTags2(item.bath_mural_place_female, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          </div>` : ""}

          ${detailSubhead("♨️ 浴場前室")}
          <p class="detail-note-tight">${escapeHtml(item.bath_anteroom_female || "不明")}</p>

          ${detailSubhead("🚰 浴場内・浴場前室に飲用可能な設備")}
          <p class="detail-note-tight">${escapeHtml(item.bath_drinking_water_female || "不明")}</p>

          ${detailSubhead("♨️ 浴場・浴槽内の期間限定イベント")}
          <p class="detail-note-tight">${escapeHtml(item.bath_event_female || "不明")}</p>
          ${item.bath_event_detail_female ? `<p class="detail-note">${escapeHtml(item.bath_event_detail_female)}</p>` : ""}

          ${detailSubhead("♨️ 浴槽内の小物（ゆず、あひる等）")}
          <p class="detail-note-tight">${escapeHtml(item.bath_toys_female || "不明")}</p>
          ${item.bath_toys_detail_female ? `<p class="detail-note">${escapeHtml(item.bath_toys_detail_female)}</p>` : ""}

          ${
            item.bath_note_female
              ? `${detailSubhead("♨️ その他 浴場・浴槽の補足事項")}<p class="detail-note">${escapeHtml(item.bath_note_female)}</p>`
              : ""
          }${noteImgs(item, "bath_note_female")}
        </section>


        <!-- 温泉情報 -->
        <section class="detail-section" data-tab="onsen">
          <h3>♨️ 温泉情報</h3>

          ${detailRow("♨️ 泉質", detailTags(item.spring_types))}

          ${detailSubhead("✨️ 温泉の適応症・効能")}
          ${detailTags(normalizeIndications(item.indications)) || `<p class="detail-note-tight">情報がありません。</p>`}

          ${detailSubhead("♨️ 温泉の状態・特徴")}
          <div id="springVoteRows" data-onsen-id="${escapeHtml(String(item.id ?? ""))}">${renderSpringVoteRows(item, springVoteCache[String(item.id)])}</div>

          ${detailSubhead("🛀 温泉の利用状況")}
          <div class="detail-grid">
            ${detailField("源泉掛け流し", item.source_free_flow)}
            ${detailField("加水", item.spring_dilution)}
            ${detailField("加温", item.spring_heating)}
            ${detailField("循環", item.spring_circulation)}
            ${detailField("消毒", item.spring_disinfection)}
          </div>
          ${noteBlock(item, "spring_usage_note")}

          <div class="detail-rows">
            ${detailRow("🌡 泉温", item.spring_temperature != null && item.spring_temperature !== "" ? tempValueHtml(`${item.spring_temperature}℃`, [item.spring_temperature]) : "")}
            ${detailRow("🌡 源泉温度", item.source_temperature != null && item.source_temperature !== "" ? tempValueHtml(`${item.source_temperature}℃`, [item.source_temperature]) : "")}
            ${detailRow("🚰 pH値", springPhHtml(item))}
            ${detailRow("🛀 浸透圧", OSM_CLASS[item.spring_osmotic] ? osmChip(item.spring_osmotic) : "")}
            ${detailRowT("♨️ 源泉名・温泉地名", item.spring_source_name)}
            ${detailRowT("♨️ 開湯年", item.spring_open_year != null && item.spring_open_year !== "" ? `${item.spring_open_year}年` : item.spring_open_year)}
          </div>
          ${noteBlock(item, "spring_open_year_note")}

          ${detailSubhead("🔍 水質検査等の情報")}
          <div class="detail-rows">
            ${detailField("🧪 温泉成分分析", item.spring_analysis) || detailRow("🧪 温泉成分分析", "")}
            ${detailRowT("分析年月日", formatJaDate(item.spring_analysis_date))}
            ${detailField("🦠 レジオネラ属菌検査", item.legionella_test) || detailRow("🦠 レジオネラ属菌検査", "")}
            ${detailRowT("分析年月日", formatJaDate(item.legionella_test_date))}
            ${detailRowT("検査結果", item.legionella_result)}
          </div>
          ${detailRow("📃 情報源", detailTags(item.spring_info_source))}
          ${detailRowT("👀 情報確認日", formatJaDate(item.spring_info_check_date))}

          ${detailSubhead("👦🏻 子どもの混浴制度")}
          <div class="detail-grid">
            ${detailField("混浴制度", item.child_mixed_bathing)}
            ${detailField("→ 年齢制限", item.child_age_limit)}
            ${detailField("→ 性別による制限", item.child_gender_limit)}
          </div>
          ${childLimitRow("👦🏻 男児", item.child_boy_age_limit, item.child_boy_grade_limit, "boy")}
          ${childLimitRow("👧🏻 女児", item.child_girl_age_limit, item.child_girl_grade_limit, "girl")}
          ${noteBlock(item, "child_mixed_bathing_note")}
          ${detailRow("📃 情報源", detailTags(item.child_info_source))}
          ${detailRowT("👀 情報確認日", formatJaDate(item.child_info_check_date))}

          ${usageNoticeDetailHTML(item)}
        </section>


        <!-- サウナ関連 -->
        <section class="detail-section" data-tab="sauna-male">
          <h3>🚹 男性 サウナ関連</h3>

          <div class="sect-box sect-sauna">
          ${item.sauna_facility_suspended_male ? `<div class="note-yellow">⚠️ 現在休止中</div>` : ""}
          ${detailSubhead("🧖‍♀️ サウナ設備")}
          <div class="detail-grid">
            ${detailField("🧖‍♀️ サウナ設備", item.sauna_facility_male)}
          </div>
          ${item.sauna_facility_male === "あり" ? `
          <div class="detail-grid">
            ${detailField("💰 サウナの料金", item.sauna_fee_type_male)}
          </div>
          ${item.sauna_fee_type_male === "別料金" ? `<div class="note-yellow">サウナの料金は料金タブをご覧ください</div>` : ""}
          <div class="detail-grid">
            ${detailField("🧖‍♀️ サウナの設置場所", item.sauna_facility_location_male)}
          </div>
          <p class="field-title">🧖‍♀️ サウナの種類</p>
          ${detailTags2(item.sauna_types_male) || `<p class="detail-note-tight">情報がありません。</p>`}

          <div class="detail-grid">${detailField("🕒 サウナの利用時間", item.sauna_hours_type_male || "不明")}</div>
          ${
            item.sauna_hours_type_male === "利用時間あり"
              ? `
                <div class="detail-grid">
                  ${detailField(
                    "平日",
                    item.sauna_hours_weekday_open_male || item.sauna_hours_weekday_close_male
                      ? `${ft(item.sauna_hours_weekday_open_male) || "?"} 〜 ${ft(item.sauna_hours_weekday_close_male) || "?"}`
                      : ""
                  )}
                  ${detailField(
                    "土曜日",
                    item.sauna_hours_saturday_open_male || item.sauna_hours_saturday_close_male
                      ? `${ft(item.sauna_hours_saturday_open_male) || "?"} 〜 ${ft(item.sauna_hours_saturday_close_male) || "?"}`
                      : ""
                  )}
                  ${detailField(
                    "日曜日",
                    item.sauna_hours_sunday_open_male || item.sauna_hours_sunday_close_male
                      ? `${ft(item.sauna_hours_sunday_open_male) || "?"} 〜 ${ft(item.sauna_hours_sunday_close_male) || "?"}`
                      : ""
                  )}
                  ${detailField(
                    "祝日",
                    item.sauna_hours_holiday_open_male || item.sauna_hours_holiday_close_male
                      ? `${ft(item.sauna_hours_holiday_open_male) || "?"} 〜 ${ft(item.sauna_hours_holiday_close_male) || "?"}`
                      : ""
                  )}
                </div>
              `
              : ""
          }

          ${pauseRangeText(item.sauna_pause_start_male, item.sauna_pause_end_male) ? `<div class="note-yellow note-split"><span>⏸ 休止時間</span><span>${escapeHtml(pauseRangeText(item.sauna_pause_start_male, item.sauna_pause_end_male))}</span></div>` : ""}

          ${detailSubhead("🌡 サウナ室の仕様")}
          <div class="detail-grid">
            ${item.sauna_temp_min_male != null || item.sauna_temp_max_male != null ? detailRow("🌡 サウナ室内の温度", `<span class="temp-range"><span class="tmp-sauna-lo">${item.sauna_temp_min_male ?? "?"}℃</span> 〜 <span class="tmp-sauna-hi">${item.sauna_temp_max_male ?? "?"}℃</span></span>`) : ""}
            ${detailField(
              "💧 サウナ室内の湿度",
              item.sauna_humidity_min_male != null || item.sauna_humidity_max_male != null
                ? `${item.sauna_humidity_min_male ?? "?"}% 〜 ${item.sauna_humidity_max_male ?? "?"}%`
                : ""
            )}
            ${detailField("👤 サウナ室内の定員", item.sauna_capacity_number_male != null ? `${item.sauna_capacity_number_male}人${item.sauna_capacity_number_male >= 30 ? "以上" : ""}` : "")}
            ${detailField("定員の目安", item.sauna_capacity_range_male)}
            ${detailField("🌡 温度計・湿度計", item.sauna_thermometer_male)}
            ${detailField("🕒 時計（現在時刻表示）", item.sauna_clock_male)}
            ${detailField("🕒 12分計", item.sauna_twelve_min_timer_male)}
            ${detailField("⏳ 砂時計", item.sauna_hourglass_male)}
            ${detailField("📺 テレビ", item.sauna_tv_male)}
            ${detailField("📺 テレビリモコン", item.sauna_tv_remote_male)}
            ${detailField("🚨 サウナ室内の非常ボタン", item.sauna_emergency_button_male)}
            ${detailField("🧺 備え付けの汗ふきタオル", item.sauna_sweat_towel_male)}
            ${detailField("🪨 サウナストーン", item.sauna_stones_male)}
          </div>

          ${splitAroma(item.sauna_stove_type_male).filter((x) => x !== "不明").length ? `
          <div class="fold-detail"><p class="fold-title">🔥 サウナストーブ</p>
          <div class="detail-grid">
            </div><p class="field-title">🔥 ストーブタイプ</p>${detailTags(splitAroma(item.sauna_stove_type_male).filter((x) => x !== "不明"))}<div class="detail-grid">
            ${detailField(
              "→ ストーブの台数",
              item.sauna_stove_count_status_male === "台数あり" && item.sauna_stove_count_male != null
                ? `${item.sauna_stove_count_male}台${item.sauna_stove_count_male >= 10 ? "以上" : ""}`
                : item.sauna_stove_count_status_male || ""
            )}
            ${detailField("ストーブの製品名・メーカー", item.sauna_stove_brand_male)}
          </div>
          </div>` : ""}

          ${item.sauna_goods_rental_male || item.sauna_goods_sale_male ? `${detailSubhead("🧖‍♀️ サウナ用品")}
          <div class="detail-grid">
            ${detailField("🧖‍♀️ サウナ用品のレンタル", item.sauna_goods_rental_male)}
            ${detailField("🧖‍♀️ サウナ用品の販売（施設内）", item.sauna_goods_sale_male)}
          </div>` : ""}
          ${item.sauna_mat_rental_male === "あり" ? `
          <div class="fold-detail"><p class="fold-title">🧖‍♀️ サウナマットの貸し出し</p>
            <div class="detail-grid">${detailField("サウナマットの貸し出し", item.sauna_mat_rental_male)}</div>
            <p class="field-title">サウナマットの種類</p>
            ${detailTags2(item.sauna_mat_type_male, 0, { cls: "b-lblue", all: true })}
            <p class="field-title">サウナマットの設置場所</p>
            ${detailTags2(splitSaunaMat(item.sauna_mat_placement_male, item.sauna_mat_usage_male).place, 0, { cls: "b-lblue", all: true })}
            <p class="field-title">サウナマットの利用方法</p>
            ${detailTags2(splitSaunaMat(item.sauna_mat_placement_male, item.sauna_mat_usage_male).usage, 0, { cls: "b-lblue", all: true })}
          </div>` : ""}
          <div class="detail-grid">
            ${item.sauna_mat_rental_male && item.sauna_mat_rental_male !== "あり" ? detailField("🧖‍♀️ サウナマットの貸し出し", item.sauna_mat_rental_male) : ""}
            ${detailRow("🧖‍♀️ サウナマットの持参", bringChip(item.sauna_mat_bring_male))}
          </div>
          <div class="mat-notice">⚠️サウナマットの貸し出しを行っていない施設では、各自で持参していなければサウナ室の利用が出来ない可能性があるためご注意ください</div>

          ${item.sauna_loyly_male === "あり" ? `
          <div class="fold-detail"><p class="fold-title">🔥 ロウリュ・アウフグース</p>
            <div class="detail-grid">
              ${detailField("🔥 ロウリュ", item.sauna_loyly_male)}
              ${detailField("→ アロマロウリュ", item.sauna_aroma_loyly_male)}
              ${splitAroma(item.sauna_aroma_type_male).length ? detailRow("アロマの種類", detailTags2(splitAroma(item.sauna_aroma_type_male), 9, { cls: "b-purple" })) : ""}
              ${detailField("→ アウフグース・熱波", item.sauna_aufguss_male)}
              ${detailField("→ 開催頻度", item.sauna_loyly_frequency_male)}
              ${detailField("開催時間", item.sauna_loyly_interval_minutes_male != null ? `${item.sauna_loyly_interval_minutes_male}分おき` : "")}
              ${detailField("→ 予約", item.sauna_loyly_reservation_male)}
            </div>
            <p class="field-title">→ ロウリュの種類</p>
            ${detailTags2(item.sauna_loyly_type_male, 0, { all: true })}
            ${noteBlock(item, "sauna_loyly_interval_note_male")}
            ${item.sauna_loyly_note_male ? `<p class="field-title">ロウリュの備考</p><p class="detail-note">${escapeHtml(item.sauna_loyly_note_male)}</p>` : ""}${noteImgs(item, "sauna_loyly_note_male")}
          </div>` : ""}

          ${item.sauna_whisking_male === "あり" || item.sauna_whisking_male === "なし" ? `<div class="detail-grid">${detailRow("🌿 ウィズキング", triChipHtml(item.sauna_whisking_male))}</div>` : ""}

          ${detailSubhead("🚪 サウナ室の出入り・照明")}
          <div class="detail-grid">
            ${detailField("🚪 サウナ室のドア", item.sauna_door_type_male)}
            ${detailField("🚪 サウナ室内から出る際", item.sauna_exit_direction_male)}
            ${detailField("💡 照明の明るさ", item.sauna_light_brightness_male)}
          </div>
          ${noteBlock(item, "sauna_room_note_male")}
          ` : ""}
          </div>

          <div class="sect-box sect-cold">
          ${detailSubhead("💧 水風呂")}
          <div class="detail-grid">
            ${detailField("💧 水風呂", item.cold_bath_availability_male)}
          </div>
          ${item.cold_bath_availability_male === "あり" ? `
          <p class="field-subtitle">💧 水風呂の形状</p>
          ${detailTags2(item.cold_bath_shape_male, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-grid">${detailField("💧 水風呂の個数", item.cold_bath_count_male != null ? `${item.cold_bath_count_male}個${item.cold_bath_count_male >= 10 ? "以上" : ""}` : "")}</div>
          <p class="field-subtitle">💧 水風呂の設置場所</p>
          ${detailTags(item.cold_bath_location_male, "loc") || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-grid">
            ${item.cold_bath_temp_min_male != null || item.cold_bath_temp_max_male != null ? detailRow("🌡 水風呂の温度", `<span class="temp-range"><span class="tmp-cold-lo">${item.cold_bath_temp_min_male ?? "?"}℃</span> 〜 <span class="tmp-cold-hi">${item.cold_bath_temp_max_male ?? "?"}℃</span></span>`) : ""}
            ${detailField("👤 水風呂の定員", item.cold_bath_capacity_male != null ? `${item.cold_bath_capacity_male}人${item.cold_bath_capacity_male >= 10 ? "以上" : ""}` : "")}
            ${detailField("💧 水風呂の深さ", item.cold_bath_depth_male != null ? `およそ  ${item.cold_bath_depth_male}cm` : "")}
          </div>
          <p class="field-subtitle">💧 水風呂の水源</p>
          ${detailTags2(item.cold_bath_source_male, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">💧 水風呂の冷却方法</p>
          ${detailTags(item.cold_bath_cooling_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">💧 水風呂の水流</p>
          ${detailTags(item.cold_bath_flow_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-grid">
            ${detailField("🚿 冷水シャワー", item.cold_shower_male)}
            ${detailField("💦 打たせ水", item.cold_bath_falling_water_male)}
          </div>
          ${noteBlock(item, "cold_bath_note_male")}
          ` : ""}
          </div>

          <div class="sect-box sect-tonoi">
          ${detailSubhead("🌿 ととのいスペース")}
          <div class="detail-grid">
            ${detailField("🌿 ととのいスペース", item.tonoi_space_male)}
          </div>
          ${item.tonoi_space_male === "あり" ? `
          ${detailSubhead("🌿 外気浴・内気浴")}
          <div class="detail-grid">${detailField("🌿 外気浴", item.outdoor_male)}</div>
          ${item.outdoor_male === "あり" ? `<p class="field-subtitle">→ 外気浴の設置場所</p>` : ""}
          ${detailTags2(item.outdoor_location_male, 0, { cls: "b-sky", all: true })}
          <div class="detail-grid">${detailField("🌿 内気浴", item.indoor_bathing_male)}</div>
          ${item.indoor_bathing_male === "あり" ? `<p class="field-subtitle">→ 内気浴の設置場所</p>` : ""}
          ${detailTags2(item.indoor_location_male, 0, { cls: "b-lime", all: true })}

          ${detailSubhead("🪑 ととのい椅子・設備")}
          <div class="detail-grid">
            ${chairRow("🪑 ととのい椅子", item.tori_toi_chair_male, item.tori_toi_chair_count_male)}
            ${chairRow("🪑 リクライニングチェア", item.recline_chair_male, item.recline_chair_count_male)}
            ${chairRow("🪑 インフィニティチェア", item.infinity_chair_male, item.infinity_chair_count_male)}
            ${chairRow("🪑 ベンチ", item.bench_male, item.bench_count_male)}
            ${chairRow("🪑 デッキチェア", item.deck_chair_male, item.deck_chair_count_male)}
          </div>
          <div class="white-frame">
          <div class="detail-grid">
            ${detailField("🌿 寝ころびスペース", item.laying_space_male)}
          </div>
          ${item.laying_space_male === "あり" ? `<p class="field-title">→ 材質</p>` : ""}
          ${detailTags2(item.laying_space_material_male, 9)}
          </div>
          ${noteBlock(item, "tori_toi_other_note_male")}

          ${detailSubhead("🏠 環境")}
          <div class="detail-grid">
            ${detailField("🏠 屋根・雨対策", item.roof_rain_protection_male)}
            ${detailField("☀️ 日なた・日陰", item.sun_shade_male)}
          </div>
          <p class="field-subtitle">🏞️ 景色・景観</p>
          ${detailTags2(item.scenery_male, 9) || `<p class="detail-note-tight">情報がありません。</p>`}

          ${noteBlock(item, "outdoor_indoor_note_male")}
          ` : ""}
          </div>
        </section>
        <section class="detail-section" data-tab="sauna-female">
          <h3>🚺 女性 サウナ関連</h3>

          <div class="sect-box sect-sauna">
          ${item.sauna_facility_suspended_female ? `<div class="note-yellow">⚠️ 現在休止中</div>` : ""}
          ${detailSubhead("🧖‍♀️ サウナ設備")}
          <div class="detail-grid">
            ${detailField("🧖‍♀️ サウナ設備", item.sauna_facility_female)}
          </div>
          ${item.sauna_facility_female === "あり" ? `
          <div class="detail-grid">
            ${detailField("💰 サウナの料金", item.sauna_fee_type_female)}
          </div>
          ${item.sauna_fee_type_female === "別料金" ? `<div class="note-yellow">サウナの料金は料金タブをご覧ください</div>` : ""}
          <div class="detail-grid">
            ${detailField("🧖‍♀️ サウナの設置場所", item.sauna_facility_location_female)}
          </div>
          <p class="field-title">🧖‍♀️ サウナの種類</p>
          ${detailTags2(item.sauna_types_female) || `<p class="detail-note-tight">情報がありません。</p>`}

          <div class="detail-grid">${detailField("🕒 サウナの利用時間", item.sauna_hours_type_female || "不明")}</div>
          ${
            item.sauna_hours_type_female === "利用時間あり"
              ? `
                <div class="detail-grid">
                  ${detailField(
                    "平日",
                    item.sauna_hours_weekday_open_female || item.sauna_hours_weekday_close_female
                      ? `${ft(item.sauna_hours_weekday_open_female) || "?"} 〜 ${ft(item.sauna_hours_weekday_close_female) || "?"}`
                      : ""
                  )}
                  ${detailField(
                    "土曜日",
                    item.sauna_hours_saturday_open_female || item.sauna_hours_saturday_close_female
                      ? `${ft(item.sauna_hours_saturday_open_female) || "?"} 〜 ${ft(item.sauna_hours_saturday_close_female) || "?"}`
                      : ""
                  )}
                  ${detailField(
                    "日曜日",
                    item.sauna_hours_sunday_open_female || item.sauna_hours_sunday_close_female
                      ? `${ft(item.sauna_hours_sunday_open_female) || "?"} 〜 ${ft(item.sauna_hours_sunday_close_female) || "?"}`
                      : ""
                  )}
                  ${detailField(
                    "祝日",
                    item.sauna_hours_holiday_open_female || item.sauna_hours_holiday_close_female
                      ? `${ft(item.sauna_hours_holiday_open_female) || "?"} 〜 ${ft(item.sauna_hours_holiday_close_female) || "?"}`
                      : ""
                  )}
                </div>
              `
              : ""
          }

          ${pauseRangeText(item.sauna_pause_start_female, item.sauna_pause_end_female) ? `<div class="note-yellow note-split"><span>⏸ 休止時間</span><span>${escapeHtml(pauseRangeText(item.sauna_pause_start_female, item.sauna_pause_end_female))}</span></div>` : ""}

          ${detailSubhead("🌡 サウナ室の仕様")}
          <div class="detail-grid">
            ${item.sauna_temp_min_female != null || item.sauna_temp_max_female != null ? detailRow("🌡 サウナ室内の温度", `<span class="temp-range"><span class="tmp-sauna-lo">${item.sauna_temp_min_female ?? "?"}℃</span> 〜 <span class="tmp-sauna-hi">${item.sauna_temp_max_female ?? "?"}℃</span></span>`) : ""}
            ${detailField(
              "💧 サウナ室内の湿度",
              item.sauna_humidity_min_female != null || item.sauna_humidity_max_female != null
                ? `${item.sauna_humidity_min_female ?? "?"}% 〜 ${item.sauna_humidity_max_female ?? "?"}%`
                : ""
            )}
            ${detailField("👤 サウナ室内の定員", item.sauna_capacity_number_female != null ? `${item.sauna_capacity_number_female}人${item.sauna_capacity_number_female >= 30 ? "以上" : ""}` : "")}
            ${detailField("定員の目安", item.sauna_capacity_range_female)}
            ${detailField("🌡 温度計・湿度計", item.sauna_thermometer_female)}
            ${detailField("🕒 時計（現在時刻表示）", item.sauna_clock_female)}
            ${detailField("🕒 12分計", item.sauna_twelve_min_timer_female)}
            ${detailField("⏳ 砂時計", item.sauna_hourglass_female)}
            ${detailField("📺 テレビ", item.sauna_tv_female)}
            ${detailField("📺 テレビリモコン", item.sauna_tv_remote_female)}
            ${detailField("🚨 サウナ室内の非常ボタン", item.sauna_emergency_button_female)}
            ${detailField("🧺 備え付けの汗ふきタオル", item.sauna_sweat_towel_female)}
            ${detailField("🪨 サウナストーン", item.sauna_stones_female)}
          </div>

          ${splitAroma(item.sauna_stove_type_female).filter((x) => x !== "不明").length ? `
          <div class="fold-detail"><p class="fold-title">🔥 サウナストーブ</p>
          <div class="detail-grid">
            </div><p class="field-title">🔥 ストーブタイプ</p>${detailTags(splitAroma(item.sauna_stove_type_female).filter((x) => x !== "不明"))}<div class="detail-grid">
            ${detailField(
              "→ ストーブの台数",
              item.sauna_stove_count_status_female === "台数あり" && item.sauna_stove_count_female != null
                ? `${item.sauna_stove_count_female}台${item.sauna_stove_count_female >= 10 ? "以上" : ""}`
                : item.sauna_stove_count_status_female || ""
            )}
            ${detailField("ストーブの製品名・メーカー", item.sauna_stove_brand_female)}
          </div>
          </div>` : ""}

          ${item.sauna_goods_rental_female || item.sauna_goods_sale_female ? `${detailSubhead("🧖‍♀️ サウナ用品")}
          <div class="detail-grid">
            ${detailField("🧖‍♀️ サウナ用品のレンタル", item.sauna_goods_rental_female)}
            ${detailField("🧖‍♀️ サウナ用品の販売（施設内）", item.sauna_goods_sale_female)}
          </div>` : ""}
          ${item.sauna_mat_rental_female === "あり" ? `
          <div class="fold-detail"><p class="fold-title">🧖‍♀️ サウナマットの貸し出し</p>
            <div class="detail-grid">${detailField("サウナマットの貸し出し", item.sauna_mat_rental_female)}</div>
            <p class="field-title">サウナマットの種類</p>
            ${detailTags2(item.sauna_mat_type_female, 0, { cls: "b-lblue", all: true })}
            <p class="field-title">サウナマットの設置場所</p>
            ${detailTags2(splitSaunaMat(item.sauna_mat_placement_female, item.sauna_mat_usage_female).place, 0, { cls: "b-lblue", all: true })}
            <p class="field-title">サウナマットの利用方法</p>
            ${detailTags2(splitSaunaMat(item.sauna_mat_placement_female, item.sauna_mat_usage_female).usage, 0, { cls: "b-lblue", all: true })}
          </div>` : ""}
          <div class="detail-grid">
            ${item.sauna_mat_rental_female && item.sauna_mat_rental_female !== "あり" ? detailField("🧖‍♀️ サウナマットの貸し出し", item.sauna_mat_rental_female) : ""}
            ${detailRow("🧖‍♀️ サウナマットの持参", bringChip(item.sauna_mat_bring_female))}
          </div>
          <div class="mat-notice">⚠️サウナマットの貸し出しを行っていない施設では、各自で持参していなければサウナ室の利用が出来ない可能性があるためご注意ください</div>

          ${item.sauna_loyly_female === "あり" ? `
          <div class="fold-detail"><p class="fold-title">🔥 ロウリュ・アウフグース</p>
            <div class="detail-grid">
              ${detailField("🔥 ロウリュ", item.sauna_loyly_female)}
              ${detailField("→ アロマロウリュ", item.sauna_aroma_loyly_female)}
              ${splitAroma(item.sauna_aroma_type_female).length ? detailRow("アロマの種類", detailTags2(splitAroma(item.sauna_aroma_type_female), 9, { cls: "b-purple" })) : ""}
              ${detailField("→ アウフグース・熱波", item.sauna_aufguss_female)}
              ${detailField("→ 開催頻度", item.sauna_loyly_frequency_female)}
              ${detailField("開催時間", item.sauna_loyly_interval_minutes_female != null ? `${item.sauna_loyly_interval_minutes_female}分おき` : "")}
              ${detailField("→ 予約", item.sauna_loyly_reservation_female)}
            </div>
            <p class="field-title">→ ロウリュの種類</p>
            ${detailTags2(item.sauna_loyly_type_female, 0, { all: true })}
            ${noteBlock(item, "sauna_loyly_interval_note_female")}
            ${item.sauna_loyly_note_female ? `<p class="field-title">ロウリュの備考</p><p class="detail-note">${escapeHtml(item.sauna_loyly_note_female)}</p>` : ""}${noteImgs(item, "sauna_loyly_note_female")}
          </div>` : ""}

          ${item.sauna_whisking_female === "あり" || item.sauna_whisking_female === "なし" ? `<div class="detail-grid">${detailRow("🌿 ウィズキング", triChipHtml(item.sauna_whisking_female))}</div>` : ""}

          ${detailSubhead("🚪 サウナ室の出入り・照明")}
          <div class="detail-grid">
            ${detailField("🚪 サウナ室のドア", item.sauna_door_type_female)}
            ${detailField("🚪 サウナ室内から出る際", item.sauna_exit_direction_female)}
            ${detailField("💡 照明の明るさ", item.sauna_light_brightness_female)}
          </div>
          ${noteBlock(item, "sauna_room_note_female")}
          ` : ""}
          </div>

          <div class="sect-box sect-cold">
          ${detailSubhead("💧 水風呂")}
          <div class="detail-grid">
            ${detailField("💧 水風呂", item.cold_bath_availability_female)}
          </div>
          ${item.cold_bath_availability_female === "あり" ? `
          <p class="field-subtitle">💧 水風呂の形状</p>
          ${detailTags2(item.cold_bath_shape_female, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-grid">${detailField("💧 水風呂の個数", item.cold_bath_count_female != null ? `${item.cold_bath_count_female}個${item.cold_bath_count_female >= 10 ? "以上" : ""}` : "")}</div>
          <p class="field-subtitle">💧 水風呂の設置場所</p>
          ${detailTags(item.cold_bath_location_female, "loc") || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-grid">
            ${item.cold_bath_temp_min_female != null || item.cold_bath_temp_max_female != null ? detailRow("🌡 水風呂の温度", `<span class="temp-range"><span class="tmp-cold-lo">${item.cold_bath_temp_min_female ?? "?"}℃</span> 〜 <span class="tmp-cold-hi">${item.cold_bath_temp_max_female ?? "?"}℃</span></span>`) : ""}
            ${detailField("👤 水風呂の定員", item.cold_bath_capacity_female != null ? `${item.cold_bath_capacity_female}人${item.cold_bath_capacity_female >= 10 ? "以上" : ""}` : "")}
            ${detailField("💧 水風呂の深さ", item.cold_bath_depth_female != null ? `およそ  ${item.cold_bath_depth_female}cm` : "")}
          </div>
          <p class="field-subtitle">💧 水風呂の水源</p>
          ${detailTags2(item.cold_bath_source_female, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">💧 水風呂の冷却方法</p>
          ${detailTags(item.cold_bath_cooling_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">💧 水風呂の水流</p>
          ${detailTags(item.cold_bath_flow_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-grid">
            ${detailField("🚿 冷水シャワー", item.cold_shower_female)}
            ${detailField("💦 打たせ水", item.cold_bath_falling_water_female)}
          </div>
          ${noteBlock(item, "cold_bath_note_female")}
          ` : ""}
          </div>

          <div class="sect-box sect-tonoi">
          ${detailSubhead("🌿 ととのいスペース")}
          <div class="detail-grid">
            ${detailField("🌿 ととのいスペース", item.tonoi_space_female)}
          </div>
          ${item.tonoi_space_female === "あり" ? `
          ${detailSubhead("🌿 外気浴・内気浴")}
          <div class="detail-grid">${detailField("🌿 外気浴", item.outdoor_female)}</div>
          ${item.outdoor_female === "あり" ? `<p class="field-subtitle">→ 外気浴の設置場所</p>` : ""}
          ${detailTags2(item.outdoor_location_female, 0, { cls: "b-sky", all: true })}
          <div class="detail-grid">${detailField("🌿 内気浴", item.indoor_bathing_female)}</div>
          ${item.indoor_bathing_female === "あり" ? `<p class="field-subtitle">→ 内気浴の設置場所</p>` : ""}
          ${detailTags2(item.indoor_location_female, 0, { cls: "b-lime", all: true })}

          ${detailSubhead("🪑 ととのい椅子・設備")}
          <div class="detail-grid">
            ${chairRow("🪑 ととのい椅子", item.tori_toi_chair_female, item.tori_toi_chair_count_female)}
            ${chairRow("🪑 リクライニングチェア", item.recline_chair_female, item.recline_chair_count_female)}
            ${chairRow("🪑 インフィニティチェア", item.infinity_chair_female, item.infinity_chair_count_female)}
            ${chairRow("🪑 ベンチ", item.bench_female, item.bench_count_female)}
            ${chairRow("🪑 デッキチェア", item.deck_chair_female, item.deck_chair_count_female)}
          </div>
          <div class="white-frame">
          <div class="detail-grid">
            ${detailField("🌿 寝ころびスペース", item.laying_space_female)}
          </div>
          ${item.laying_space_female === "あり" ? `<p class="field-title">→ 材質</p>` : ""}
          ${detailTags2(item.laying_space_material_female, 9)}
          </div>
          ${noteBlock(item, "tori_toi_other_note_female")}

          ${detailSubhead("🏠 環境")}
          <div class="detail-grid">
            ${detailField("🏠 屋根・雨対策", item.roof_rain_protection_female)}
            ${detailField("☀️ 日なた・日陰", item.sun_shade_female)}
          </div>
          <p class="field-subtitle">🏞️ 景色・景観</p>
          ${detailTags2(item.scenery_female, 9) || `<p class="detail-note-tight">情報がありません。</p>`}

          ${noteBlock(item, "outdoor_indoor_note_female")}
          ` : ""}
          </div>
        </section>

        <!-- シャワー -->
        <section class="detail-section" data-tab="amenity-male">
          <h3>🚹 男性 シャワー</h3>
          <div class="frame-box fb-blue">
          <div class="detail-grid">
            ${detailField("🚿 シャワーの数", item.shower_count_male)}
          </div>
          <p class="field-subtitle">🚿 シャワーの種類</p>
          ${detailTags(item.shower_type_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-gap"></div>
          <div class="detail-grid">
            ${detailField("🚿 シャワーヘッドの種類・メーカー等", item.shower_head_info_male)}
            ${detailField("🚰 吐水口・カラン", item.shower_faucet_male)}
          </div>
          </div>
          <div class="detail-grid">
            ${detailField("🚿 シャワーブース", item.shower_booth_male)}
            ${detailField("🚿 洗い場仕切り", item.wash_area_divider_male)}
            ${detailField("🗑 くず入れ（浴場内）", item.bath_trash_bin_male)}
            ${detailField("🚿 かけ湯", item.pre_rinse_water_male)}
          </div>
          ${noteBlock(item, "shower_note_male")}
        </section>

        <!-- アメニティ -->
        <section class="detail-section" data-tab="amenity-male">
          <h3>🚹 男性 アメニティ・備品</h3>
          <div class="frame-box fb-yellow"><p class="frame-title">浴場内のアメニティ</p><div class="detail-grid">
            ${detailField("🧴 ｼｬﾝﾌﾟｰ・ｺﾝﾃﾞｨｼｮﾅｰ", item.shampoo_conditioner_male)}
            ${detailField("🧴 ボディソープ", item.body_soap_male)}
            ${detailField("🧼 石鹸", item.soap_male)}
            ${detailField("🧴 洗顔フォーム（浴場内）", item.face_wash_male)}
            ${detailField("🧴 クレンジング（浴場内）", item.cleansing_male)}
            ${detailField("🪣 洗面器・桶", item.basin_male)}
            ${detailField("🪑 浴場内の椅子", item.bath_chair_male)}
            ${detailField("🪑 シャワーチェア", item.shower_chair_male)}
          </div></div>
          <div class="frame-box fb-pink"><p class="frame-title">ドライヤー</p><div class="detail-grid">
            ${detailField("🔌 ドライヤー", item.dryer_status_male)}
            ${detailField("ドライヤーの個数", dryerCountText(item.dryer_count_male))}
            ${dryerFeeRow(item.dryer_fee_male, item.dryer_fee_seconds_male, item.dryer_fee_yen_male)}
            ${detailField("ドライヤーの種類・メーカー", item.dryer_brand_male)}
            ${detailField("ドライヤー持ち込み", item.dryer_bring_own_male)}
          </div></div>
          <div class="frame-box fb-green"><p class="frame-title">更衣室内のアメニティ</p><div class="detail-grid">
            ${detailField("🪥 ティッシュ", item.tissue_male)}
            ${detailField("🪥 綿棒", item.cotton_swab_male)}
            ${detailField("🪥 化粧品", item.cosmetics_male)}
            ${detailField("🪮 くし・ブラシ", item.comb_brush_male)}
            ${detailField("🪥 ヘアゴム", item.hair_tie_male)}
            ${detailField("💄 パウダールーム", item.powder_room_male)}
            ${detailField("💄 洗面台", item.vanity_male)}
            ${detailField("🚰 冷水機", item.water_cooler_male)}
            ${detailField("🔌 扇風機", item.fan_male)}
            ${detailField("🌡 体重計・体脂肪計", item.scale_male)}
            ${detailField("🌡 血圧計", item.blood_pressure_monitor_male)}
            ${detailField("🗑 ごみ箱", item.trash_bin_male)}
            ${detailField("🪑 更衣室内の椅子", item.locker_room_chair_male)}
            ${detailField("👶🏻 ベビーチェア", item.baby_chair_male)}
            ${detailField("👶🏻 ベビーベッド", item.baby_bed_male)}
          </div></div>
          ${noteBlock(item, "amenity_note_male")}
        </section>
        <section class="detail-section" data-tab="amenity-female">
          <h3>🚺 女性 シャワー</h3>
          <div class="frame-box fb-blue">
          <div class="detail-grid">
            ${detailField("🚿 シャワーの数", item.shower_count_female)}
          </div>
          <p class="field-subtitle">🚿 シャワーの種類</p>
          ${detailTags(item.shower_type_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-gap"></div>
          <div class="detail-grid">
            ${detailField("🚿 シャワーヘッドの種類・メーカー等", item.shower_head_info_female)}
            ${detailField("🚰 吐水口・カラン", item.shower_faucet_female)}
          </div>
          </div>
          <div class="detail-grid">
            ${detailField("🚿 シャワーブース", item.shower_booth_female)}
            ${detailField("🚿 洗い場仕切り", item.wash_area_divider_female)}
            ${detailField("🗑 くず入れ（浴場内）", item.bath_trash_bin_female)}
            ${detailField("🚿 かけ湯", item.pre_rinse_water_female)}
          </div>
          ${noteBlock(item, "shower_note_female")}
        </section>

        <!-- アメニティ -->
        <section class="detail-section" data-tab="amenity-female">
          <h3>🚺 女性 アメニティ・備品</h3>
          <div class="frame-box fb-yellow"><p class="frame-title">浴場内のアメニティ</p><div class="detail-grid">
            ${detailField("🧴 ｼｬﾝﾌﾟｰ・ｺﾝﾃﾞｨｼｮﾅｰ", item.shampoo_conditioner_female)}
            ${detailField("🧴 ボディソープ", item.body_soap_female)}
            ${detailField("🧼 石鹸", item.soap_female)}
            ${detailField("🧴 洗顔フォーム（浴場内）", item.face_wash_female)}
            ${detailField("🧴 クレンジング（浴場内）", item.cleansing_female)}
            ${detailField("🪣 洗面器・桶", item.basin_female)}
            ${detailField("🪑 浴場内の椅子", item.bath_chair_female)}
            ${detailField("🪑 シャワーチェア", item.shower_chair_female)}
          </div></div>
          <div class="frame-box fb-pink"><p class="frame-title">ドライヤー</p><div class="detail-grid">
            ${detailField("🔌 ドライヤー", item.dryer_status_female)}
            ${detailField("ドライヤーの個数", dryerCountText(item.dryer_count_female))}
            ${dryerFeeRow(item.dryer_fee_female, item.dryer_fee_seconds_female, item.dryer_fee_yen_female)}
            ${detailField("ドライヤーの種類・メーカー", item.dryer_brand_female)}
            ${detailField("ドライヤー持ち込み", item.dryer_bring_own_female)}
          </div></div>
          <div class="frame-box fb-green"><p class="frame-title">更衣室内のアメニティ</p><div class="detail-grid">
            ${detailField("🪥 ティッシュ", item.tissue_female)}
            ${detailField("🪥 綿棒", item.cotton_swab_female)}
            ${detailField("🪥 化粧品", item.cosmetics_female)}
            ${detailField("🪮 くし・ブラシ", item.comb_brush_female)}
            ${detailField("🪥 ヘアゴム", item.hair_tie_female)}
            ${detailField("💄 パウダールーム", item.powder_room_female)}
            ${detailField("💄 洗面台", item.vanity_female)}
            ${detailField("🚰 冷水機", item.water_cooler_female)}
            ${detailField("🔌 扇風機", item.fan_female)}
            ${detailField("🌡 体重計・体脂肪計", item.scale_female)}
            ${detailField("🌡 血圧計", item.blood_pressure_monitor_female)}
            ${detailField("🗑 ごみ箱", item.trash_bin_female)}
            ${detailField("🪑 更衣室内の椅子", item.locker_room_chair_female)}
            ${detailField("👶🏻 ベビーチェア", item.baby_chair_female)}
            ${detailField("👶🏻 ベビーベッド", item.baby_bed_female)}
          </div></div>
          ${noteBlock(item, "amenity_note_female")}
        </section>

        <!-- ロッカー -->
        <section class="detail-section" data-tab="locker-male">
          <h3>🚹 男性 ロッカー</h3>
          <div class="detail-grid">
            ${detailField("🔐 ロッカー数", item.locker_count_male)}
          </div>
          <p class="field-subtitle">🔐 ロッカーキーの仕組み</p>
          ${detailTags2(renameLockerKeys(item.locker_key_type_male)) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">⌚️ リストバンドの種類</p>
          ${detailTags2(item.locker_wristband_type_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">⌚️ リストバンド用途</p>
          ${detailTags2(item.locker_wristband_use_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">🔐 ロッカーの大きさ</p>
          ${detailTags2(item.locker_size_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-gap"></div>
          <div class="detail-grid">
            ${detailField("🔐 ロッカー内の仕切り・2段タイプ", item.locker_divider_male)}
            ${detailField("👕 ロッカー内のハンガー", item.locker_hanger_male)}
            ${detailField("📱 ロッカー内の小物入れ", item.locker_small_item_box_male)}
            ${detailField("🔑 貴重品預け用ロッカー", item.locker_valuables_male)}
            ${detailField("🔐 レンタルロッカー", item.locker_rental_male)}
            ${detailField("👜 キャリーケース預け", item.locker_suitcase_male)}
          </div>
          ${noteBlock(item, "locker_note_male")}
        </section>

        <!-- 靴箱 -->
        <section class="detail-section" data-tab="locker-male">
          <h3>${shoeSame ? "👟 靴箱（男女共通）" : "🚹 男性 靴箱"}</h3>
          <div class="detail-grid">
            ${detailField("👟 靴箱数", item.shoebox_count_male)}
            ${shoeFeeRow(item.shoebox_fee_male, item.shoebox_fee_yen_male)}
          </div>
          <p class="field-subtitle">👟 靴箱の仕組み</p>
          ${detailTags2(item.shoebox_type_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">🔐 靴箱の鍵の仕組み</p>
          ${detailTags2(item.shoebox_key_type_male) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${noteBlock(item, "shoebox_note_male")}
        </section>
        <section class="detail-section" data-tab="locker-female">
          <h3>🚺 女性 ロッカー</h3>
          <div class="detail-grid">
            ${detailField("🔐 ロッカー数", item.locker_count_female)}
          </div>
          <p class="field-subtitle">🔐 ロッカーキーの仕組み</p>
          ${detailTags2(renameLockerKeys(item.locker_key_type_female)) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">⌚️ リストバンドの種類</p>
          ${detailTags2(item.locker_wristband_type_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">⌚️ リストバンド用途</p>
          ${detailTags2(item.locker_wristband_use_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">🔐 ロッカーの大きさ</p>
          ${detailTags2(item.locker_size_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-gap"></div>
          <div class="detail-grid">
            ${detailField("🔐 ロッカー内の仕切り・2段タイプ", item.locker_divider_female)}
            ${detailField("👕 ロッカー内のハンガー", item.locker_hanger_female)}
            ${detailField("📱 ロッカー内の小物入れ", item.locker_small_item_box_female)}
            ${detailField("🔑 貴重品預け用ロッカー", item.locker_valuables_female)}
            ${detailField("🔐 レンタルロッカー", item.locker_rental_female)}
            ${detailField("👜 キャリーケース預け", item.locker_suitcase_female)}
          </div>
          ${noteBlock(item, "locker_note_female")}
        </section>

        <!-- 靴箱 -->
        ${shoeSame ? "" : `<section class="detail-section" data-tab="locker-female">
          <h3>🚺 女性 靴箱</h3>
          <div class="detail-grid">
            ${detailField("👟 靴箱数", item.shoebox_count_female)}
            ${shoeFeeRow(item.shoebox_fee_female, item.shoebox_fee_yen_female)}
          </div>
          <p class="field-subtitle">👟 靴箱の仕組み</p>
          ${detailTags2(item.shoebox_type_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">🔐 靴箱の鍵の仕組み</p>
          ${detailTags2(item.shoebox_key_type_female) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${noteBlock(item, "shoebox_note_female")}
        </section>`}

        <!-- 家族・貸切風呂 -->
        <section class="detail-section" data-tab="private">
          <h3>👨‍👩‍👦 家族・貸切風呂</h3>
          ${renderPrivateBathDetail(item)}
        </section>

        <!-- トイレ・バリアフリー -->
        <section class="detail-section" data-tab="toilet">
          <h3>🚻 トイレ・バリアフリー</h3>

          <p class="field-subtitle">🚻 トイレの設置場所</p>
          <div class="detail-grid">
            ${detailField("💁 ロビー・受付", item.toilet_location_lobby)}
            ${detailField("🚹 男性更衣室内のトイレ", item.toilet_mens_changing_room)}
            ${detailField("🚺 女性更衣室内のトイレ", item.toilet_womens_changing_room)}
          </div>
          ${item.toilet_location_other ? `<p class="detail-note">${escapeHtml(item.toilet_location_other)}</p>` : ""}

          <p class="field-subtitle">🚽 トイレの種類</p>
          ${detailTags(item.toilet_types) || `<p class="detail-note-tight">情報がありません。</p>`}

          <div class="detail-gap"></div>

          <div class="detail-grid">
            ${detailField("♿️ 身障者用・多目的トイレ", item.toilet_accessible)}
            ${detailField("♿️ 車椅子対応トイレ", item.toilet_wheelchair)}
            ${detailField("♿️ オストメイト対応トイレ", item.toilet_ostomate)}
            ${detailField("👶🏻 おむつ交換台", item.toilet_diaper_table)}
            ${detailField("👶🏻 ベビーチェア", item.toilet_baby_chair_in_toilet)}
          </div>

          <div class="detail-gap"></div>

          <div class="detail-grid detail-grid-large">
            ${detailField("♿️ スロープ", item.toilet_slope)}
            ${detailField("🛗 エレベーター・エスカレーター", item.toilet_elevator)}
          </div>
          ${noteBlock(item, "toilet_barrier_free_note")}
        </section>


        <!-- お食事処・売店・自動販売機 -->
        <section class="detail-section" data-tab="dining">
          <h3>🛋 お食事処・売店・自動販売機</h3>

          <p class="frame-title box-title bt-restaurant">🍴 お食事処</p>
          <div class="sect-box sect-restaurant">
          <div class="detail-grid">
            ${detailField("🍴 お食事処", item.restaurant_status)}
          </div>
          ${item.restaurant_status === "あり" ? `
          <p class="field-subtitle">🍴 お食事処の種類</p>
          ${detailTags2((item.restaurant_types || []).filter((v) => v !== "なし"), 0, { wide: ["お食事処・レストラン", "ドリンクコーナー"], cls: "b-purple" }) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${item.restaurant_feature ? `<p class="field-subtitle">🍜 お食事処の特徴（メニュー・名物等）</p><p class="detail-note">${escapeHtml(item.restaurant_feature)}</p>` : ""}
          <div class="detail-gap"></div>
          ${fxNameRow(item, "restaurant")}
          <div class="detail-grid">
            ${detailField("🕒 営業時間（お食事処）", item.restaurant_hours_type)}
          </div>
          ${
            item.restaurant_hours_type === "営業時間あり"
              ? `<div class="detail-grid">
                  ${detailField("営業時間", `${ft(item.restaurant_open_time) || "?"} 〜 ${ft(item.restaurant_close_time) || "?"}`)}
                  ${detailField("ラストオーダー", item.restaurant_last_order)}
                </div>`
              : ""
          }
          ${additionalHoursHtml(item.restaurant_additional_hours, "ラストオーダー") ? detailRow("🕒 追加の営業時間（お食事処）", `<span class="fee-txt add-hours">${additionalHoursHtml(item.restaurant_additional_hours, "ラストオーダー")}</span>`, "hours-d") : ""}
          ${fxPhoneRow(item, "restaurant")}
          ${detailRow("💴 決済方法（お食事処）", detailTags2(item.restaurant_payment, 0, { nowrap: true }), "pay-row")}
          <p class="field-subtitle">🍺 その他の情報</p>
          ${detailTags2(item.restaurant_other_info, 7, { pair: ["座席あり", "個室・座敷あり"], cls: "b-purple" }) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${noteBlock(item, "restaurant_note")}
          ` : ""}
          </div>

          <div class="detail-gap"></div>

          <p class="frame-title box-title bt-vending">🥤 自動販売機</p>
          <div class="sect-box sect-vending">
          <div class="detail-grid">
            ${detailField("🥤 自動販売機", item.vending_machine_status)}
          </div>
          ${item.vending_machine_status === "あり" ? `
          <div class="detail-grid">
            ${detailField("🚮 リサイクルボックス", item.recycle_box_status)}
          </div>
          <p class="field-subtitle">🥤 自動販売機の種類</p>
          ${detailTags(item.vending_machine_types) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">🥤 設置場所</p>
          ${detailTags(item.vending_machine_location) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${noteBlock(item, "vending_machine_note")}
          ` : ""}
          </div>

          <div class="detail-gap"></div>

          <p class="frame-title box-title bt-shop">🛍 売店コーナー</p>
          <div class="sect-box sect-shop">
          <div class="detail-grid">
            ${detailField("🛍 売店コーナー", item.shop_status)}
          </div>
          ${item.shop_status === "あり" ? `
          ${fxNameRow(item, "shop")}
          <div class="detail-grid">
            ${detailField("🕒 営業時間（売店）", item.shop_hours_type)}
          </div>
          ${
            item.shop_hours_type === "利用時間あり"
              ? `<div class="detail-grid">
                  ${detailField("営業時間", `${ft(item.shop_hours_open) || "?"} 〜 ${ft(item.shop_hours_close) || "?"}`)}
                </div>`
              : ""
          }
          ${additionalHoursHtml(item.shop_additional_hours, "ラストオーダー") ? detailRow("🕒 追加の営業時間（売店）", `<span class="fee-txt add-hours">${additionalHoursHtml(item.shop_additional_hours, "ラストオーダー")}</span>`, "hours-d") : ""}
          ${fxPhoneRow(item, "shop")}
          ${item.convenience_store_status && item.convenience_store_status !== "不明" ? `<div class="detail-grid">
            ${detailField("🏪 コンビニエンスストア", item.convenience_store_status)}
            ${item.convenience_store_status === "あり" ? convenienceHoursRow(item) : ""}
          </div>` : ""}
          <p class="field-subtitle">🛍 売店コーナーの品揃え</p>
          ${detailTags(item.shop_items, "b-pink") || `<p class="detail-note-tight">情報がありません。</p>`}
          ${detailRow("💴 決済方法（売店）", detailTags2(item.shop_payment, 0, { nowrap: true }), "pay-row")}
          ${noteBlock(item, "shop_note")}
          ` : ""}
          </div>
        </section>

        <!-- 休憩スペース・マッサージ -->
        <section class="detail-section" data-tab="rest-massage">
          <h3>🛋 休憩スペース・マッサージ</h3>

          <div class="sect-box sect-rest">
          <div class="detail-grid">
            ${detailField("🛋 休憩スペース", item.rest_space_status)}
          </div>
          ${item.rest_space_status === "あり" ? `
          <p class="field-subtitle">🛋 休憩スペースの形式</p>
          ${detailTags2(item.rest_space_type, 6) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${detailRow("🛋 利用条件", restChip("cond", item.rest_space_condition))}
          ${detailRow("🪙 利用料金", `<span class="fee-val">${restChip("fee", item.rest_space_fee_type)}${item.rest_space_fee_type === "別料金" && item.rest_space_fee_amount != null && item.rest_space_fee_amount !== "" ? `<span class="fee-txt">${escapeHtml(String(item.rest_space_fee_amount))}円</span>` : ""}</span>`)}
          <div class="detail-gap"></div>
          ${hoursTypeRow("🕒 利用時間（休憩スペース）", REST_HOURS_NORM[item.rest_space_hours_type] || item.rest_space_hours_type, restSpaceHoursList(item))}
          ${pauseRangeText(item.rest_space_pause_start, item.rest_space_pause_end) ? `<div class="detail-grid">${detailField("⏸ 休止時間（休憩スペース）", pauseRangeText(item.rest_space_pause_start, item.rest_space_pause_end))}</div>` : ""}
          <div class="detail-gap"></div>
          ${detailRow("🕒 1人あたりの利用時間", `<span class="fee-val">${restChip("per", item.rest_space_per_person_type)}${item.rest_space_per_person_type === "時間指定" && item.rest_space_per_person_minutes != null && item.rest_space_per_person_minutes !== "" ? `<span class="fee-txt">${escapeHtml(String(item.rest_space_per_person_minutes))}分</span>` : ""}</span>`)}
          <div class="detail-gap"></div>
          <div class="afterbath-box">
          <div class="detail-grid">
            ${detailField("🍵 湯上がりサービス", item.afterbath_service_status)}
          </div>
          ${
            item.afterbath_service_status === "あり"
              ? `<div class="detail-grid">
                  ${detailField("🍵 サービス内容", item.afterbath_service_content)}
                  ${detailField("🕒 提供時間", pauseRangeText(item.afterbath_service_start, item.afterbath_service_end))}
                </div>
                ${noteBlock(item, "afterbath_service_note")}`
              : ""
          }
          </div>
          ${noteBlock(item, "rest_space_note")}
          ` : ""}
          </div>

          <div class="detail-gap"></div>

          <div class="sect-box sect-massage">
          <div class="detail-grid">
            ${detailField("💆‍♀️ マッサージ・リラクゼーション施設", item.massage_status)}
          </div>
          ${item.massage_status === "あり" ? `
          <p class="field-subtitle">💆‍♀️ 施設の種類</p>
          ${detailTags2(item.massage_types, 8) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${
            Array.isArray(item.massage_menu_fees) && item.massage_menu_fees.length
              ? `<p class="field-title">💰 メニュー・料金</p>
                <div class="detail-tags tags-2 fee-tags">${item.massage_menu_fees
                  .map((f) => `<span class="badge badge-wide">${escapeHtml(f.name)}：${f.minutes != null ? `${f.minutes}分${Number(f.minutes) === 125 ? "以上" : ""}` : "?分"}  ${f.price != null ? `${f.price}円${Number(f.price) === 20100 ? "以上" : ""}` : "?円"}</span>`)
                  .join("")}</div>`
              : ""
          }
          <div class="detail-gap"></div>
          ${fxNameRow(item, "massage")}
          ${hoursTypeRow("🕒 営業時間（マッサージ）", item.massage_hours_type, [{ open: item.massage_hours_open, close: item.massage_hours_close }])}
          ${additionalHoursHtml(item.massage_additional_hours) ? detailRow("🕒 追加の営業時間", `<span class="fee-txt add-hours">${additionalHoursHtml(item.massage_additional_hours)}</span>`, "hours-d") : ""}
          ${pauseRangeText(item.massage_pause_start, item.massage_pause_end) ? `<div class="detail-grid">${detailField("⏸ 休止時間（マッサージ）", pauseRangeText(item.massage_pause_start, item.massage_pause_end))}</div>` : ""}
          ${fxPhoneRow(item, "massage")}
          ${noteBlock(item, "massage_note")}
          ` : ""}
          </div>

          <div class="sect-box sect-massage-chair">
          <div class="detail-grid">
            ${detailField("💆‍♀️ マッサージチェア", item.massage_chair_status)}
          </div>
          ${item.massage_chair_status === "あり" ? `
          <div class="detail-grid">
            ${detailField("⏸ 休止時間", pauseRangeText(item.massage_chair_pause_start, item.massage_chair_pause_end))}
            ${detailField("💺 設置台数", wheelText(item.massage_chair_count, 20, "台"))}
            ${detailField("🕒 時間", Number(item.massage_chair_minutes) === -1 ? "不明" : item.massage_chair_minutes != null && Number(item.massage_chair_minutes) === 0 ? "制限なし" : wheelText(item.massage_chair_minutes, 60, "分"))}
            ${detailField("💰 料金", Number(item.massage_chair_price) === -1 ? "不明" : item.massage_chair_price != null && Number(item.massage_chair_price) === 0 ? "無料" : wheelText(item.massage_chair_price, 500, "円"))}
          </div>
          ` : ""}
          </div>
        </section>

        <!-- レンタルスペース・その他の施設 -->
        <section class="detail-section" data-tab="rental-misc">
          <h3>🛋 レンタルスペース・その他の施設</h3>

          <div class="sect-box sect-rental">
          <div class="detail-grid">
            ${detailField("💬 レンタルスペース", item.rental_space_status)}
          </div>
          ${item.rental_space_status === "あり" ? `
          <div class="detail-grid">
            ${detailField("⏸ 休止時間（レンタルスペース）", pauseRangeText(item.rental_space_pause_start, item.rental_space_pause_end))}
            ${detailField("👩🏻‍💻 コワーキングスペース", item.coworking_space_status)}
            ${item.coworking_space_status === "あり" ? detailField("⏸ 休止時間（コワーキングスペース）", pauseRangeText(item.coworking_pause_start, item.coworking_pause_end)) : ""}
          </div>
          <p class="field-subtitle">👩🏻‍💻 設備の特徴</p>
          ${detailTags2(item.coworking_features, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          ${noteBlock(item, "coworking_note")}
          ` : ""}
          </div>

          <div class="detail-gap"></div>

          <div class="sect-box sect-pool">
          <div class="detail-grid">
            ${detailField("🏊 プール", item.pool_facility_status)}
          </div>
          ${item.pool_facility_status === "あり" ? `
          <div class="detail-grid">
            ${fxNameRow(item, "pool")}
            ${detailField("⏸ 休止時間", pauseRangeText(item.pool_pause_start, item.pool_pause_end))}
            ${detailRow("🌡 水温", miscChip("temp", item.pool_water_temp))}
            ${detailRow("📍 設置場所", miscChip("loc", item.pool_location))}
            ${detailRow("🏊 遊泳", miscChip("swim", item.pool_swim_type))}
            ${detailRow("🛟 浮き輪の着用", miscChip("use", item.pool_float_use))}
            ${detailRow("🛟 浮き輪の貸し出し", miscChip("rental", item.pool_float_rental))}
            ${detailField("🦯 プール内の手すり", item.pool_handrail)}
            ${fxPhoneRow(item, "pool")}
          </div>` : ""}
          </div>

          <div class="sect-box sect-lodging">
          <div class="detail-grid">
            ${detailField("🛌 宿泊施設", item.accommodation_status)}
            ${renderAccommodationDetail(item)}
          </div>
          </div>

          <div class="detail-grid">
            ${detailField("🕹 ゲームコーナー・ガチャガチャ", item.game_corner_status)}
            ${detailField("👧🏻 キッズコーナー", item.kids_corner_status)}
            ${detailField("🏓 卓球スペース", item.table_tennis_status)}
            ${detailField("☀️ 屋外施設", item.outdoor_facility_status)}
            ${detailField("♨️ 足湯", item.foot_bath_status)}
            ${detailField("🪨 岩盤浴", item.ganbanyoku_status)}
            ${detailField("👟 トレーニングルーム", item.training_room_status)}
            ${detailField("🧺 コインランドリー", item.coin_laundry_status)}
            ${detailField("💇‍♀️ 美容院・理容室", item.beauty_salon_status)}
            ${detailField("🚰 源泉持ち帰り", item.spring_takeaway_status)}
            ${item.spring_drinking_status === "あり" && item.spring_drinking_note
              ? `<div class="drink-box">${detailField("🚰 飲泉コーナー", item.spring_drinking_status)}<div class="usage-detail-row detail-info-row"><span class="dir-label"><span class="drink-ul">📝 泉質の特徴など</span></span></div><p class="detail-note drink-note-text">${escapeHtml(item.spring_drinking_note)}</p></div>`
              : detailField("🚰 飲泉コーナー", item.spring_drinking_status)}
            ${detailField("🍹 黒酢コーナー", item.black_vinegar_status)}
            ${detailField("🥚 温泉たまご", item.onsen_tamago_status)}
            ${detailRow("🛜 Wi-Fi", `<span class="fee-val">${miscChip("fee", item.wifi_facility)}${item.wifi_facility === "有料" && miscFeeText(item.wifi_fee_minutes, item.wifi_fee_price) ? `<span class="fee-txt">${miscFeeText(item.wifi_fee_minutes, item.wifi_fee_price)}</span>` : ""}</span>`, "pay-row")}
            ${detailRow("🔌 充電スポット", `<span class="fee-val">${miscChip("fee", item.charging_spot)}${item.charging_spot === "有料" && miscFeeText(item.charging_fee_minutes, item.charging_fee_price) ? `<span class="fee-txt">${miscFeeText(item.charging_fee_minutes, item.charging_fee_price)}</span>` : ""}</span>`, "pay-row")}
            ${detailField("🚑 AED", item.aed_facility_status)}
            ${detailField("🏥 救護室", item.first_aid_room_status)}
          </div>
          ${noteBlock(item, "other_facility_note")}
        </section>

        <!-- 駐車場・駐輪場 -->
        <section class="detail-section" data-tab="parking">
          <h3>🅿️ 駐車場・駐輪場</h3>
          <div class="detail-grid">
            ${detailField("🅿️ 駐車場", item.parking_status)}
            ${detailField("🅿️ 駐車可能台数", item.parking_capacity)}
            ${detailRow("💰 駐車料金", `<span class="fee-val">${item.parking_fee_type === "無料" ? chipHtml("c-blue", "無料") : item.parking_fee_type === "有料" ? chipHtml("c-yellow", "有料") : triChipHtml("不明")}${item.parking_fee_type === "有料" && item.parking_fee_amount != null && item.parking_fee_amount !== "" ? `<span class="fee-txt">${escapeHtml(wheelText(item.parking_fee_amount, 2000, "円"))}</span>` : ""}</span>`, "pay-row")}
          </div>
          <p class="field-subtitle">🆓 利用条件</p>
          ${detailTags2(parkingConditionList(item.parking_conditions), 9, { map: parkingBadge }) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">🅿️ 駐車場の種類</p>
          ${detailTags2(item.parking_types, 9) || `<p class="detail-note-tight">情報がありません。</p>`}
          <p class="field-subtitle">♿️ ﾊﾞﾘｱﾌﾘｰ・大型車対応</p>
          ${detailTags2(item.parking_accessible, 0, { all: true }) || `<p class="detail-note-tight">情報がありません。</p>`}
          <div class="detail-gap"></div>
          <div class="detail-grid">
            ${detailField("🚗 多忙期の臨時駐車場", item.parking_temporary)}
            ${detailField("🏍 バイク駐車場", item.motorcycle_parking)}
            ${detailField("🚲 駐輪場", item.bicycle_parking)}
          </div>
          ${noteBlock(item, "parking_note")}
        </section>

        <!-- ユーザー情報 -->
        <section class="detail-section" data-tab="user">
          <h3>⭐️ ユーザー情報</h3>
          <p class="field-title">🚗 みんなの交通手段</p>
          <div id="transportStats" class="visit-stats"><p class="detail-note-tight">読み込んでいます…</p></div>
          <p class="field-title">🥵 混雑状況の目安</p>
          <div id="crowdStats" class="visit-stats"><p class="detail-note-tight">読み込んでいます…</p></div>
          ${detailRow("✍️ 情報源", detailTags2(item.user_info_source, 9))}
          ${(() => {
            const summary = window.__ratingSummary?.[item.id];
            return detailRow("⭐️ 評価", summary && summary.count
              ? `⭐️ ${summary.average.toFixed(1)}　${summary.count}件の評価`
              : "まだ評価がありません");
          })()}
          <p class="field-title">📝 みんなの感想</p>
          <div id="onsenReviewsList" class="reviews-list"><p class="detail-note-tight">読み込んでいます…</p></div>
          <div id="userPhotosWrap" class="hidden">
            <p class="field-title">📷 投稿された写真</p>
            <div id="userPhotoStrip" class="photo-strip"></div>
            <p class="photo-gallery-note">写真はユーザーが投稿し、管理者が確認したものです。<br>個人情報や不適切な写真は「報告する」ボタンからご報告ください。</p>
          </div>
        </section>

      </div>
    `;
  }

  // 詳細画面：施設名の見出しが画面から出たら、上部に「📍地域 施設名 営業状態」を固定表示
  function updateDetailStickyBar() {
    const bar = $("detailStickyBar");
    const view = $("detailView");
    if (!bar) return;
    if (!view || view.classList.contains("hidden")) { bar.classList.remove("show"); return; }
    const head = document.querySelector("#detailView .detail-heading-block");
    const siteHeader = document.querySelector("body > header, header");
    const headerBottom = siteHeader ? Math.max(0, siteHeader.getBoundingClientRect().bottom) : 0;
    bar.style.top = `${headerBottom}px`;
    const passed = head ? head.getBoundingClientRect().bottom < headerBottom + 4 : false;
    bar.classList.toggle("show", passed);
    document.documentElement.style.setProperty("--dsb-bottom", `${Math.round(headerBottom + (passed ? bar.offsetHeight : 0))}px`);
  }
  let detailStickyTick = false;
  window.addEventListener("scroll", () => {
    if (detailStickyTick) return;
    detailStickyTick = true;
    requestAnimationFrame(() => { detailStickyTick = false; updateDetailStickyBar(); });
  }, { passive: true });

  function switchDetailTab(tabKey, { keepPosition = false } = {}) {
    const bar = $("detailTabBar");
    const beforeY = window.scrollY;
    const beforeBarTop = bar ? bar.getBoundingClientRect().top : 0;

    document.querySelectorAll('.detail-section[data-tab]').forEach((section) => {
      section.classList.toggle("tab-active", section.dataset.tab === tabKey);
    });
    document.querySelectorAll("#detailTabBar .tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tabTarget === tabKey);
    });
    const detailView = $("detailView");

    if (!keepPosition) {
      // 詳細ページを開いた時：一番上から表示
      if (detailView) detailView.scrollTop = 0;
      window.scrollTo(0, 0);
      return;
    }

    // タブを押した時：切り替え先の内容が短くても空白ができないよう、余分な高さは足さない。
    // スクロールしていた場合は、タブの内容の先頭（固定ヘッダー・タブバーの直下）に合わせる
    const spacer0 = $("detailTabSpacer");
    if (spacer0) spacer0.style.height = "0px";
    const sec = document.querySelector(".detail-section.tab-active");
    if (sec) {
      const offset = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dsb-bottom")) || 0) + (bar ? bar.offsetHeight : 0);
      const target = Math.max(0, sec.getBoundingClientRect().top + window.scrollY - offset - 8);
      window.scrollTo(0, beforeY > target ? target : beforeY);
    }
  }


  // ---------------------------------------------------------
  // ⚠️ 利用時の注意事項（4状態を順番に切り替えるボタン）
  // ---------------------------------------------------------
  const USAGE_STATES = [
    { value: "不明", label: "不明" },
    { value: "制限なし", label: "🙆🏻‍♀️ 制限なし" },
    { value: "条件付き可", label: "⚠️ 条件付き可" },
    { value: "禁止・不可", label: "🚫 禁止・不可" }
  ];
  const USAGE_ITEMS_ENTRY = [["age", "年齢制限"], ["tattoo", "タトゥー・刺青"], ["tattoo_sticker", "→ シールペイント・タトゥーシールも対象"], ["pet", "ペット同伴"], ["sick", "体調不良者"], ["period", "生理中"], ["pregnant", "妊娠中"], ["chronic", "持病"], ["diaper", "おむつ着用者"], ["drunk", "泥酔者"], ["yakuza", "暴力団関係者"]];
  const USAGE_ITEMS_INSIDE = [["photo", "写真撮影"], ["video", "動画撮影"], ["smartphone", "スマートフォン使用"], ["smartwatch", "スマートウォッチ着用"], ["food", "飲食物持ち込み"], ["alcohol", "酒類持ち込み"], ["bath_goods", "浴室用品の持ち込み"], ["toys", "浮き輪・おもちゃ持ち込み"], ["swimsuit", "水着着用"], ["smoking", "館内喫煙"], ["reentry", "再入館"]];

  function setUsageToggle(btn, value) {
    let idx = USAGE_STATES.findIndex((s) => s.value === value);
    if (idx < 0) idx = 0;
    btn.dataset.state = String(idx);
    btn.textContent = USAGE_STATES[idx].label;
  }

  function refreshUsageAge() {
    const btn = document.querySelector('.usage-toggle[data-usage-key="age"]');
    const wrap = $("usageAgeWrap");
    if (!btn || !wrap) return;
    wrap.classList.toggle("hidden", !["2", "3"].includes(btn.dataset.state));
  }

  function resetUsageToggles() {
    document.querySelectorAll(".usage-toggle").forEach((btn) => setUsageToggle(btn, "不明"));
    refreshUsageAge();
  }

  function collectUsageNotice() {
    const out = {};
    document.querySelectorAll(".usage-toggle").forEach((btn) => {
      const v = USAGE_STATES[Number(btn.dataset.state) || 0].value;
      if (v !== "不明") out[btn.dataset.usageKey] = v;
    });
    return out;
  }

  function populateUsageNotice(item) {
    const data = item && item.usage_notice && typeof item.usage_notice === "object" ? item.usage_notice : {};
    document.querySelectorAll(".usage-toggle").forEach((btn) => setUsageToggle(btn, data[btn.dataset.usageKey] || "不明"));
    setValue("usageAgeLimit", item ? item.usage_age_limit : "");
    setValue("usageNoticeNote", item ? item.usage_notice_note : "");
    refreshUsageAge();
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest && e.target.closest(".usage-toggle");
    if (!btn) return;
    setUsageToggle(btn, USAGE_STATES[((Number(btn.dataset.state) || 0) + 1) % USAGE_STATES.length].value);
    refreshUsageAge();
    btn.dispatchEvent(new Event("input", { bubbles: true })); // 下書き保存などに変更を知らせる
  });

  function usageNoticeDetailHTML(item) {
    const data = item.usage_notice && typeof item.usage_notice === "object" ? item.usage_notice : {};
    const cls = { "制限なし": "u-free", "条件付き可": "u-cond", "禁止・不可": "u-ban" };
    const label = { "制限なし": "🙆🏻‍♀️ 制限なし", "条件付き可": "⚠️ 条件付き可", "禁止・不可": "🚫 禁止・不可" };
    const rows = (list) => list
      .filter(([k]) => data[k] && data[k] !== "不明")
      .map(([k, l]) => {
        const age = k === "age" && item.usage_age_limit != null && item.usage_age_limit !== "" && ["条件付き可", "禁止・不可"].includes(data[k])
          ? `（${escapeHtml(String(item.usage_age_limit))}歳以上から）` : "";
        return `<div class="usage-detail-row"><span>${escapeHtml(l.replace(/^→ /, "→ "))}</span><span class="usage-chip ${cls[data[k]] || ""}">${label[data[k]] || escapeHtml(data[k])}${age}</span></div>`;
      }).join("");
    const entry = rows(USAGE_ITEMS_ENTRY);
    const inside = rows(USAGE_ITEMS_INSIDE);
    return `
      ${detailSubhead("⚠️ 利用時の注意事項")}
      <p class="field-subtitle">入館・利用制限</p>
      ${entry || `<p class="detail-note-tight">情報がありません。</p>`}
      <p class="field-subtitle">館内利用時</p>
      ${inside || `<p class="detail-note-tight">情報がありません。</p>`}
      ${noteBlock(item, "usage_notice_note")}
    `;
  }


  // ---------------------------------------------------------
  // 📷 施設の写真（投稿・表示）
  //   保存先：Supabase Storage「facility-photos」＋ テーブル onsen_photos
  //   投稿 → status="pending"（審査待ち）→ 管理者が承認すると詳細画面に表示
  // ---------------------------------------------------------
  const PHOTO_BUCKET = "facility-photos";
  const PHOTO_MAX_SIDE = 1600;
  const PHOTO_MAX_BYTES = 20 * 1024 * 1024;
  const PHOTO_MAX_BATCH = 10;
  let photoSelection = []; // 投稿前に選んだ写真 [{ file, url }]

  function photoPublicUrl(path) {
    if (!supabaseClient || !path) return "";
    return supabaseClient.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl || "";
  }

  // 画像を縮小して JPEG に作り直す（この時、位置情報などの撮影データ[EXIF]は残らない）
  async function compressImageFile(file) {
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) {
      bitmap = await new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("画像を読み込めませんでした。")); };
        img.src = url;
      });
    }
    const w0 = bitmap.width || bitmap.naturalWidth;
    const h0 = bitmap.height || bitmap.naturalHeight;
    if (!w0 || !h0) throw new Error("画像を読み込めませんでした。");
    const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(w0, h0));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    if (bitmap.close) bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error("画像を変換できませんでした。");
    return blob;
  }

  function photoStatusLabel(status) {
    if (status === "approved") return { text: "掲載中", cls: "ok" };
    if (status === "rejected") return { text: "掲載見送り", cls: "ng" };
    return { text: "審査中", cls: "wait" };
  }

  async function loadMyFacilityPhotos() {
    const box = $("myPhotoList");
    if (!box) return;
    if (!supabaseClient || !currentUser || !editingId) {
      box.innerHTML = `<p class="note-inline">まだ投稿はありません。</p>`;
      return;
    }
    const { data, error } = await supabaseClient
      .from("onsen_photos")
      .select("id, storage_path, status, created_at")
      .eq("onsen_id", String(editingId))
      .eq("user_id", currentUser.id)
      .order("created_at", { ascending: false });
    if (error) { box.innerHTML = `<p class="note-inline">読み込めませんでした。</p>`; return; }
    if (!data || !data.length) { box.innerHTML = `<p class="note-inline">まだ投稿はありません。</p>`; return; }
    box.innerHTML = data.map((p) => {
      const st = photoStatusLabel(p.status);
      return `<div class="my-photo" data-photo-id="${escapeHtml(String(p.id))}" data-path="${escapeHtml(p.storage_path)}">
        <img src="${escapeHtml(photoPublicUrl(p.storage_path))}" alt="" loading="lazy">
        <span class="photo-badge ${st.cls}">${st.text}</span>
        <button type="button" class="photo-del" data-photo-del="${escapeHtml(String(p.id))}" aria-label="この写真を削除" title="削除">✕</button>
      </div>`;
    }).join("");
  }

  function updatePhotoSubmitState() {
    const btn = $("photoSubmitButton");
    if (!btn) return;
    const ready = !!(supabaseClient && editingId) &&
      $("photoAgreeFacility")?.checked && $("photoAgreeOwn")?.checked && $("photoAgreePrivacy")?.checked &&
      photoSelection.length > 0;
    btn.disabled = !ready || btn.dataset.busy === "1";
  }

  function refreshPhotoSection() {
    const note = $("photoPostStatusNote");
    if (!note) return;
    if (!supabaseClient) note.textContent = "※ オンラインでデータベースに接続している時のみ投稿できます。";
    else if (!editingId) note.textContent = "※ 写真は、施設を登録したあと（その施設の編集画面）から投稿できます。";
    else note.textContent = "この施設の写真を1枚ずつ投稿できます。";
    updatePhotoSubmitState();
    loadMyFacilityPhotos();
  }

  function renderPhotoPreviews() {
    const box = $("photoPreviewList");
    if (box) {
      box.innerHTML = photoSelection.map((p, i) => `
        <div class="photo-preview-item">
          <img src="${p.url}" alt="選んだ写真 ${i + 1}">
          <button type="button" class="photo-preview-remove" data-photo-remove="${i}" aria-label="この写真を外す">✕</button>
        </div>`).join("");
    }
    const btn = $("photoSubmitButton");
    if (btn) btn.textContent = photoSelection.length > 1 ? `📤 選んだ ${photoSelection.length} 枚の写真を投稿する` : "📤 選んだ写真を投稿する";
    updatePhotoSubmitState();
  }

  function addPhotoFiles(fileList) {
    const msg = $("photoPostMessage");
    let skipped = 0, tooMany = false;
    Array.from(fileList || []).forEach((f) => {
      if (!/^image\//.test(f.type)) { skipped++; return; }
      if (f.size > PHOTO_MAX_BYTES) { skipped++; return; }
      if (photoSelection.some((p) => p.file.name === f.name && p.file.size === f.size && p.file.lastModified === f.lastModified)) return;
      if (photoSelection.length >= PHOTO_MAX_BATCH) { tooMany = true; return; }
      photoSelection.push({ file: f, url: URL.createObjectURL(f) });
    });
    if (msg) {
      msg.textContent = tooMany ? `1回に投稿できるのは${PHOTO_MAX_BATCH}枚までです。` : skipped ? "画像ではないファイル、または大きすぎるファイル（20MB超）は除きました。" : "";
    }
    renderPhotoPreviews();
  }

  function clearPhotoPostInputs() {
    ["photoAgreeFacility", "photoAgreeOwn", "photoAgreePrivacy"].forEach((id) => { if ($(id)) $(id).checked = false; });
    if ($("photoFile")) $("photoFile").value = "";
    photoSelection.forEach((p) => URL.revokeObjectURL(p.url));
    photoSelection = [];
    renderPhotoPreviews();
  }

  async function submitFacilityPhoto() {
    const btn = $("photoSubmitButton");
    const msg = $("photoPostMessage");
    const setMsg = (t) => { if (msg) msg.textContent = t; };
    if (!supabaseClient || !editingId || !photoSelection.length) return;
    if (!(await ensureUser())) { setMsg("投稿できませんでした。ログインしてからお試しください。" + anonHint()); return; }
    if (!$("photoAgreeFacility").checked || !$("photoAgreeOwn").checked || !$("photoAgreePrivacy").checked) {
      setMsg("3つの確認事項すべてにチェックしてください。");
      return;
    }

    btn.dataset.busy = "1";
    btn.disabled = true;
    const targets = photoSelection.slice();
    let done = 0;
    let lastError = "";
    for (let i = 0; i < targets.length; i++) {
      setMsg(`アップロード中です…（${i + 1} / ${targets.length}）`);
      const target = targets[i];
      let path = "";
      try {
        const blob = await compressImageFile(target.file);
        const uid = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
        path = `${currentUser.id}/${uid}.jpg`;
        const up = await supabaseClient.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
        if (up.error) throw up.error;
        const ins = await supabaseClient.from("onsen_photos").insert({
          onsen_id: String(editingId),
          user_id: currentUser.id,
          storage_path: path,
          status: "pending"
        });
        if (ins.error) {
          await supabaseClient.storage.from(PHOTO_BUCKET).remove([path]);
          throw ins.error;
        }
        done++;
        // 投稿できた写真は、選択中の一覧から外す
        const idx = photoSelection.indexOf(target);
        if (idx >= 0) { URL.revokeObjectURL(target.url); photoSelection.splice(idx, 1); }
      } catch (error) {
        const m = String(error && error.message || "");
        lastError = /row-level security|policy/i.test(m)
          ? "審査待ちの写真がたまっているため、これ以上は投稿できません（審査待ちは10枚までです）。"
          : (m || "不明なエラー");
        break;
      }
    }
    renderPhotoPreviews();
    if (lastError) {
      setMsg(`${done}枚投稿しました。残りは投稿できませんでした：${lastError}`);
    } else {
      setMsg(`${done}枚の写真を投稿しました。管理者が確認したあとに掲載されます。ありがとうございます！`);
      ["photoAgreeFacility", "photoAgreeOwn", "photoAgreePrivacy"].forEach((id) => { if ($(id)) $(id).checked = false; });
    }
    if (done) loadMyFacilityPhotos();
    btn.dataset.busy = "0";
    updatePhotoSubmitState();
  }

  // 投稿された写真の一覧（ギャラリー）＋ いいね
  const likeLabel = (n) => `👍🏻 ${Number(n) || 0} いいね`;

  async function togglePhotoLike(btn) {
    const id = btn.dataset.likeId;
    if (!supabaseClient || !id) return;
    if (!(await ensureUser())) {
      alert("いいねするにはログインが必要です。");
      openAuthModal();
      return;
    }
    if (btn.dataset.busy === "1") return;
    btn.dataset.busy = "1";
    const photo = (window.__detailPhotos || []).find((p) => String(p.id) === String(id));
    const wasLiked = btn.classList.contains("liked");
    const apply = (liked) => {
      btn.classList.toggle("liked", liked);
      if (photo) { photo.liked = liked; photo.likes = Math.max(0, (photo.likes || 0) + (liked === wasLiked ? 0 : liked ? 1 : -1)); }
      btn.textContent = likeLabel(photo ? photo.likes : 0);
    };
    apply(!wasLiked);
    const res = wasLiked
      ? await supabaseClient.from("onsen_photo_likes").delete().eq("photo_id", id).eq("user_id", currentUser.id)
      : await supabaseClient.from("onsen_photo_likes").insert({ photo_id: id, user_id: currentUser.id });
    if (res.error) {
      apply(wasLiked);
      alert(`いいねできませんでした：${res.error.message || "不明なエラー"}`);
    }
    btn.dataset.busy = "0";
  }

  async function openPhotoGallery() {
    const photos = window.__detailPhotos || [];
    if (!photos.length) return;
    // 自分がいいね済みの写真を調べる
    if (supabaseClient && currentUser) {
      try {
        const { data } = await supabaseClient.from("onsen_photo_likes").select("photo_id").eq("user_id", currentUser.id).in("photo_id", photos.map((p) => p.id));
        const mine = new Set((data || []).map((r) => String(r.photo_id)));
        photos.forEach((p) => { p.liked = mine.has(String(p.id)); });
      } catch (e) { /* いいね済み表示ができなくても一覧は見られる */ }
    } else {
      photos.forEach((p) => { p.liked = false; });
    }
    document.getElementById("photoGallery")?.remove();
    const root = document.createElement("div");
    root.id = "photoGallery";
    root.className = "photo-gallery";
    root.innerHTML = `
      <div class="photo-gallery-sheet" role="dialog" aria-label="投稿された写真">
        <div class="photo-gallery-head"><strong>📷 投稿された写真（${photos.length}枚）</strong><button type="button" class="photo-gallery-close" aria-label="閉じる">✕</button></div>
        <div class="photo-gallery-grid">${photos.map((p) => `
          <div class="photo-gallery-cell">
            <button type="button" class="photo-gallery-item" data-url="${escapeHtml(p.url)}"><img src="${escapeHtml(p.url)}" alt="投稿写真" loading="lazy"></button>
            <button type="button" class="photo-like${p.liked ? " liked" : ""}" data-like-id="${escapeHtml(String(p.id))}">${likeLabel(p.likes)}</button>
          </div>`).join("")}</div>
        <p class="photo-gallery-note">写真はユーザーが投稿し、管理者が確認したものです。<br>個人情報や不適切な写真は「報告する」ボタンからご報告ください。</p>
      </div>
      <div class="photo-lightbox hidden"><img alt="拡大した写真"></div>`;
    document.body.appendChild(root);
    document.body.classList.add("modal-open");
    const close = () => { root.remove(); document.body.classList.remove("modal-open"); };
    const box = root.querySelector(".photo-lightbox");
    root.addEventListener("click", (e) => {
      const like = e.target.closest(".photo-like");
      if (like) { togglePhotoLike(like); return; }
      if (e.target === root || e.target.closest(".photo-gallery-close")) { close(); return; }
      const item = e.target.closest(".photo-gallery-item");
      if (item) { box.querySelector("img").src = item.dataset.url; box.classList.remove("hidden"); return; }
      if (e.target.closest(".photo-lightbox")) box.classList.add("hidden");
    });
  }

  // ---------------------------------------------------------
  // 備考・補足事項欄への画像添付
  //  ・フォーム：各欄の下に「🖼 画像を添付」。送信時に Storage（facility-photos/<ユーザーID>/notes/）へアップロード
  //  ・保存先：onsen_database.note_images（jsonb：{ 列名: [画像URL, …] }）。他の項目と同じく管理者の承認後に反映
  // ---------------------------------------------------------
  const NOTE_FIELD_COLS = {"hoursNote": "hours_note", "closedDayPatternNote": "closed_day_pattern_note", "closedDaysNote": "closed_days_note", "disabilityFeeNote": "disability_fee_note", "discountSupplementaryNote": "discount_supplementary_note", "priceNote": "price_note", "maleBathNote": "bath_note_male", "femaleBathNote": "bath_note_female", "springUsageNote": "spring_usage_note", "springOpenYearNote": "spring_open_year_note", "childMixedBathingNote": "child_mixed_bathing_note", "usageNoticeNote": "usage_notice_note", "maleSaunaLoylyIntervalNote": "sauna_loyly_interval_note_male", "maleSaunaLoylyNote": "sauna_loyly_note_male", "maleSaunaRoomNote": "sauna_room_note_male", "maleColdBathNote": "cold_bath_note_male", "maleToriToiOtherNote": "tori_toi_other_note_male", "maleOutdoorIndoorNote": "outdoor_indoor_note_male", "femaleSaunaLoylyIntervalNote": "sauna_loyly_interval_note_female", "femaleSaunaLoylyNote": "sauna_loyly_note_female", "femaleSaunaRoomNote": "sauna_room_note_female", "femaleColdBathNote": "cold_bath_note_female", "femaleToriToiOtherNote": "tori_toi_other_note_female", "femaleOutdoorIndoorNote": "outdoor_indoor_note_female", "maleShowerNote": "shower_note_male", "maleAmenityNote": "amenity_note_male", "femaleShowerNote": "shower_note_female", "femaleAmenityNote": "amenity_note_female", "maleLockerNote": "locker_note_male", "maleShoeboxNote": "shoebox_note_male", "femaleLockerNote": "locker_note_female", "femaleShoeboxNote": "shoebox_note_female", "pbNote": "private_bath_note", "toiletBarrierFreeNote": "toilet_barrier_free_note", "restaurantNote": "restaurant_note", "vendingMachineNote": "vending_machine_note", "shopNote": "shop_note", "afterBathServiceNote": "afterbath_service_note", "restSpaceNote": "rest_space_note", "massageNote": "massage_note", "coworkingNote": "coworking_note", "accNote": "accommodation_note", "otherFacilityNote": "other_facility_note", "parkingNote": "parking_note", "membershipTermsNote": "membership_terms_note", "note": "note"};
  const NOTE_IMG_MAX = 10;
  let noteImageState = {}; // 列名 -> [{ url?, file?, preview? }]

  function initNoteAttachments() {
    Object.entries(NOTE_FIELD_COLS).forEach(([id, col]) => {
      const ta = $(id);
      if (!ta || ta.dataset.noteAttach) return;
      ta.dataset.noteAttach = "1";
      const box = document.createElement("div");
      box.className = "note-attach";
      box.dataset.col = col;
      box.innerHTML = `<input type="file" accept="image/*" multiple class="note-attach-file hidden"><button type="button" class="note-attach-btn secondary">🖼 画像を添付</button><span class="note-attach-count"></span><div class="note-attach-list"></div>`;
      (ta.closest("label") || ta).after(box);
    });
  }

  function renderNoteAttach(col) {
    const box = document.querySelector(`.note-attach[data-col="${col}"]`);
    if (!box) return;
    const list = noteImageState[col] || [];
    box.querySelector(".note-attach-list").innerHTML = list.map((e, i) => `
      <div class="note-thumb"><img src="${escapeHtml(e.url || e.preview)}" alt="添付画像"><button type="button" class="note-attach-del" data-i="${i}" aria-label="この画像を外す">×</button></div>`).join("");
    box.querySelector(".note-attach-count").textContent = list.length ? `${list.length} / ${NOTE_IMG_MAX}枚` : "";
    const btn = box.querySelector(".note-attach-btn");
    if (btn) btn.disabled = list.length >= NOTE_IMG_MAX;
  }

  function resetNoteImages() {
    Object.values(noteImageState).flat().forEach((e) => { if (e.preview) URL.revokeObjectURL(e.preview); });
    noteImageState = {};
    document.querySelectorAll(".note-attach").forEach((box) => renderNoteAttach(box.dataset.col));
  }

  function populateNoteImages(item) {
    resetNoteImages();
    const src = item && item.note_images && typeof item.note_images === "object" ? item.note_images : {};
    Object.entries(src).forEach(([col, urls]) => {
      if (Array.isArray(urls)) noteImageState[col] = urls.filter((u) => /^https?:\/\//i.test(String(u))).map((url) => ({ url }));
    });
    document.querySelectorAll(".note-attach").forEach((box) => renderNoteAttach(box.dataset.col));
  }

  function collectNoteImages() {
    const out = {};
    Object.entries(noteImageState).forEach(([col, list]) => {
      const urls = list.filter((e) => e.url).map((e) => e.url);
      if (urls.length) out[col] = urls;
    });
    return out;
  }

  function hasPendingNoteFiles() {
    return Object.values(noteImageState).some((list) => list.some((e) => e.file));
  }

  async function uploadNoteImages() {
    const uploaded = [];
    try {
      for (const list of Object.values(noteImageState)) {
        for (const e of list) {
          if (!e.file) continue;
          const blob = await compressImageFile(e.file);
          const uid = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
          const path = `${currentUser.id}/notes/${uid}.jpg`;
          const up = await supabaseClient.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
          if (up.error) throw up.error;
          uploaded.push(path);
          e.url = photoPublicUrl(path);
          if (e.preview) URL.revokeObjectURL(e.preview);
          delete e.file; delete e.preview;
        }
      }
    } catch (error) {
      if (uploaded.length) { try { await supabaseClient.storage.from(PHOTO_BUCKET).remove(uploaded); } catch (e) { /* 後始末の失敗は無視 */ } }
      throw new Error("備考欄の画像をアップロードできませんでした。" + (error && error.message ? `（${error.message}）` : ""));
    }
    return collectNoteImages();
  }

  function setupNoteAttachEvents() {
    initNoteAttachments();
    const form = $("form");
    if (!form) return;
    form.addEventListener("click", (event) => {
      const btn = event.target.closest(".note-attach-btn");
      if (btn) { btn.closest(".note-attach").querySelector(".note-attach-file").click(); return; }
      const del = event.target.closest(".note-attach-del");
      if (del) {
        const col = del.closest(".note-attach").dataset.col;
        const e = (noteImageState[col] || []).splice(Number(del.dataset.i), 1)[0];
        if (e && e.preview) URL.revokeObjectURL(e.preview);
        renderNoteAttach(col);
      }
    });
    form.addEventListener("change", (event) => {
      const input = event.target.closest && event.target.closest(".note-attach-file");
      if (!input) return;
      const col = input.closest(".note-attach").dataset.col;
      const list = (noteImageState[col] = noteImageState[col] || []);
      [...input.files].forEach((file) => {
        if (list.length >= NOTE_IMG_MAX) return;
        if (!/^image\//.test(file.type) && !/\.(heic|heif|jpe?g|png|webp)$/i.test(file.name)) return;
        if (file.size > 25 * 1024 * 1024) { alert(`「${file.name}」は大きすぎます（25MBまで）。`); return; }
        list.push({ file, preview: URL.createObjectURL(file) });
      });
      input.value = "";
      renderNoteAttach(col);
    });
  }

  // 詳細画面：備考の画像（タップで拡大）
  function noteImgs(item, col) {
    const urls = item && item.note_images && Array.isArray(item.note_images[col]) ? item.note_images[col] : [];
    const safe = urls.filter((u) => /^https?:\/\//i.test(String(u)));
    if (!safe.length) return "";
    const cnt = safe.length >= 5 ? "more" : String(safe.length);
    return `<div class="note-images cnt-${cnt}">${safe.map((u) => `<button type="button" class="note-img" data-url="${escapeHtml(u)}"><img src="${escapeHtml(u)}" alt="備考の画像" loading="lazy"></button>`).join("")}</div>`;
  }
  function noteBlock(item, col) {
    const text = item && item[col] ? `<p class="detail-note">${escapeHtml(item[col])}</p>` : "";
    return text + noteImgs(item, col);
  }

  // ユーザー情報タブ：投稿された写真を横スライドで表示（いいね付き）
  async function renderUserPhotoStrip() {
    const photos = window.__detailPhotos || [];
    const wrap = $("userPhotosWrap");
    const strip = $("userPhotoStrip");
    if (!wrap || !strip || !photos.length) return;
    if (supabaseClient && currentUser) {
      try {
        const { data } = await supabaseClient.from("onsen_photo_likes").select("photo_id").eq("user_id", currentUser.id).in("photo_id", photos.map((p) => p.id));
        const mine = new Set((data || []).map((r) => String(r.photo_id)));
        photos.forEach((p) => { p.liked = mine.has(String(p.id)); });
      } catch (e) { /* いいね済み表示ができなくても写真は見られる */ }
    }
    strip.innerHTML = photos.map((p) => `
      <div class="photo-strip-cell">
        <button type="button" class="photo-strip-img" data-url="${escapeHtml(p.url)}"><img src="${escapeHtml(p.url)}" alt="投稿写真" loading="lazy"></button>
        <button type="button" class="photo-like${p.liked ? " liked" : ""}" data-like-id="${escapeHtml(String(p.id))}">${likeLabel(p.likes)}</button>
      </div>`).join("");
    wrap.classList.remove("hidden");
  }



  // ---------------------------------------------------------
  // みんなの交通手段／混雑状況の目安（onsen_visit_reports から集計）
  // ---------------------------------------------------------
  const TRANSPORT_ICONS = { "自家用車": "🚗", "公共交通機関": "🚃", "タクシー": "🚕", "バス（ツアーなど）": "🚌", "自転車": "🚲", "徒歩": "🚶", "その他": "❓" };
  const CROWD_LEVELS = [
    { key: "誰もいない", short: "ガラガラ", cls: "crowd-blue" },
    { key: "ゆったり利用できる", short: "ゆったり", cls: "crowd-green" },
    { key: "比較的空いている", short: "やや空き", cls: "crowd-lime" },
    { key: "通常程度", short: "普通", cls: "crowd-yellow" },
    { key: "やや混雑", short: "やや混雑", cls: "crowd-orange" },
    { key: "混雑している", short: "混雑", cls: "crowd-red" },
    { key: "入場制限あり", short: "入場制限", cls: "crowd-purple" }
  ];
  const CROWD_BANDS = [
    { label: "〜10時台", test: (h) => h <= 10 },
    { label: "11〜15時台", test: (h) => h >= 11 && h <= 15 },
    { label: "16〜19時台", test: (h) => h >= 16 && h <= 19 },
    { label: "20時以降", test: (h) => h >= 20 }
  ];
  const WEEK_JA = ["日", "月", "火", "水", "木", "金", "土"];
  const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // 月曜はじまり

  function renderTransportStats(rows) {
    if (!rows.length) return `<p class="detail-note-tight">まだ投票がありません。「✨ かんたん評価」や編集画面から投票できます。</p>`;
    const counts = {};
    rows.forEach((r) => { counts[r.transport] = (counts[r.transport] || 0) + 1; });
    const total = rows.length;
    const list = Object.entries(counts).sort((x, y) => y[1] - x[1]);
    const top = list[0][1];
    return list.map(([name, n]) => {
      const pct = Math.round((n / total) * 100);
      const first = n === top;
      return `<div class="vs-row${first ? " vs-top" : ""}"><span class="vs-label"><span class="vs-mark">${TRANSPORT_ICONS[name] || "❓"} ${escapeHtml(name)}</span></span><span class="vs-bar"><i style="width:${pct}%"></i></span><span class="vs-val">${pct}%</span></div>`;
    }).join("");
  }

  function renderCrowdStats(rows) {
    if (!rows.length) return `<p class="detail-note-tight">まだ投票がありません。「✨ かんたん評価」や編集画面から投票できます。</p>`;
    const cell = {}; // `${曜日}-${帯}` -> { sum, n }
    rows.forEach((r) => {
      const lv = CROWD_LEVELS.findIndex((l) => l.key === r.crowd);
      if (lv < 0 || r.visit_hour == null || !r.visit_date) return;
      const wd = new Date(`${String(r.visit_date).slice(0, 10)}T00:00:00`).getDay();
      const bi = CROWD_BANDS.findIndex((b) => b.test(Number(r.visit_hour)));
      if (Number.isNaN(wd) || bi < 0) return;
      const k = `${wd}-${bi}`;
      (cell[k] = cell[k] || { sum: 0, n: 0 });
      cell[k].sum += lv; cell[k].n += 1;
    });
    const entries = Object.entries(cell).map(([k, v]) => {
      const [wd, bi] = k.split("-").map(Number);
      return { wd, bi, n: v.n, lv: Math.round(v.sum / v.n), avg: v.sum / v.n };
    });
    if (!entries.length) return `<p class="detail-note-tight">まだ投票がありません。</p>`;
    const head = `<tr><th></th>${CROWD_BANDS.map((b) => `<th>${b.label}</th>`).join("")}</tr>`;
    const body = WEEK_ORDER.map((wd) => `<tr><th>${WEEK_JA[wd]}</th>${CROWD_BANDS.map((_, bi) => {
      const e = entries.find((x) => x.wd === wd && x.bi === bi);
      if (!e) return `<td class="vs-empty">−</td>`;
      const L = CROWD_LEVELS[e.lv];
      return `<td><span class="vs-crowd ${L.cls}" title="${escapeHtml(L.key)}（${e.n}票）">${L.short}</span></td>`;
    }).join("")}</tr>`).join("");
    const name = (e) => `${WEEK_JA[e.wd]}曜 ${CROWD_BANDS[e.bi].label}`;
    const sorted = entries.slice().sort((x, y) => x.avg - y.avg || y.n - x.n);
    const quiet = sorted.filter((e) => e.avg <= 2.4).slice(0, 3);
    const busy = sorted.slice().reverse().filter((e) => e.avg >= 3.6).slice(0, 3);
    const tips = [
      quiet.length ? `<p class="vs-tip">👍 空いていそう：${quiet.map((e) => `${name(e)}ごろ（${CROWD_LEVELS[e.lv].key}）`).join("、")}</p>` : "",
      busy.length ? `<p class="vs-tip">⚠️ 混みやすそう：${busy.map((e) => `${name(e)}ごろ（${CROWD_LEVELS[e.lv].key}）`).join("、")}</p>` : ""
    ].join("");
    return `${tips}<div class="vs-table-wrap"><table class="vs-table">${head}${body}</table></div>
      <p class="vs-note">${rows.length}件の投票をもとにした目安です（票が少ないと実際と違うことも）</p>`;
  }

  async function hydrateVisitStats(onsenId) {
    const tBox = $("transportStats"), cBox = $("crowdStats");
    if (!tBox && !cBox) return;
    if (!supabaseClient) {
      if (tBox) tBox.innerHTML = `<p class="detail-note-tight">オンライン時に表示されます。</p>`;
      if (cBox) cBox.innerHTML = `<p class="detail-note-tight">オンライン時に表示されます。</p>`;
      return;
    }
    try {
      const { data, error } = await supabaseClient.from("onsen_visit_reports").select("visit_date, visit_hour, transport, crowd").eq("onsen_id", String(onsenId)).limit(3000);
      if (error) throw error;
      const rows = data || [];
      if ($("transportStats")) $("transportStats").innerHTML = renderTransportStats(rows);
      if ($("crowdStats")) $("crowdStats").innerHTML = renderCrowdStats(rows);
    } catch (e) {
      if (tBox) tBox.innerHTML = `<p class="detail-note-tight">読み込めませんでした。</p>`;
      if (cBox) cBox.innerHTML = `<p class="detail-note-tight">読み込めませんでした。</p>`;
    }
  }

  // 編集画面：「今日訪問した」ボタンでの投票（1人1日1票。別の日にまた訪問したら、もう一度押して投票できる）
  const vv = { crowd: "" };
  function localTodayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function setupVisitVoteBox() {
    const box = $("visitVoteBox");
    if (!box) return;
    box.addEventListener("click", async (event) => {
      const cb = event.target.closest("#vvCrowd button");
      if (cb) {
        vv.crowd = cb.dataset.crowd;
        $("vvCrowd").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.crowd === vv.crowd));
        return;
      }
      if (!event.target.closest("#vvSubmit")) return;
      const msg = $("vvMsg");
      const say = (t, bad) => { msg.textContent = t; msg.classList.toggle("easy-error", !!bad); msg.classList.remove("hidden"); };
      if (!supabaseClient) return say("オンラインでデータベースに接続しているときだけ投票できます。", true);
      if (!(await ensureUser())) return say("投票できませんでした。ログインしてからお試しください。" + anonHint(), true);
      if (!editingId) return say("投票は、登録済みの施設の編集画面からできます。", true);
      const tr = document.querySelector('input[name="vvTransport"]:checked');
      if (!tr) return say("交通手段を選んでください。", true);
      if ($("visitVoteHour").value === "") return say("訪問した時間帯を選んでください。", true);
      if (!vv.crowd) return say("混雑具合を選んでください。", true);
      const dup = await findVisitConflict(editingId, localTodayStr(), $("visitVoteHour").value);
      if (dup && !window.confirm(`すでに投稿した内容があります。\n\n・${dup}\n\nこの内容を、今回の投稿で上書きしますか？\n（キャンセルすると送信しません）`)) return;
      const btn = $("vvSubmit"); btn.disabled = true;
      try {
        const { error } = await upsertVisitReport({
          onsen_id: String(editingId), user_id: currentUser.id, visit_date: localTodayStr(), visit_hour: Number($("visitVoteHour").value),
          transport: tr.value, transport_other: null, crowd: vv.crowd, not_onsen: false, updated_at: new Date().toISOString()
        });
        if (error) throw error;
        say("📍 今日の訪問を投票しました。ありがとうございます！（同じ日の同じ時間帯にもう一度押すと、その投票が上書きされます）");
      } catch (e) {
        say("投票できませんでした：" + (e && e.message ? e.message : "不明なエラー"), true);
      }
      btn.disabled = false;
    });
    // 時間帯の初期値は「いま」の時間
    if ($("visitVoteHour") && $("visitVoteHour").value === "") { $("visitVoteHour").value = String(new Date().getHours()); }
    refreshWheelFields();
  }

  // 編集画面の「更新」を押したとき、入力済みの交通手段・混雑度も訪問投票として一緒に送る
  async function submitVisitVoteFromEditForm(onsenId) {
    try {
      const tr = document.querySelector('input[name="vvTransport"]:checked');
      if (!tr && !vv.crowd) return "";
      if (!tr || !vv.crowd) return "※ 交通手段と混雑具合は、両方を選んだときだけ投票されます。\n\n";
      if (!supabaseClient || !currentUser || String(onsenId).startsWith("local-")) return "";
      const hour = $("visitVoteHour")?.value;
      if (hour === "" || hour == null) return "※ 訪問した時間帯を選んでいないため、交通手段・混雑具合は投票されませんでした。\n\n";
      const dup = await findVisitConflict(onsenId, localTodayStr(), hour);
      if (dup && !window.confirm(`すでに投稿した内容があります。\n\n・${dup}\n\n交通手段・混雑具合を、今回の入力で上書きしますか？\n（キャンセルすると、交通手段・混雑具合だけ送信しません）`)) return "";
      const { error } = await upsertVisitReport({
        onsen_id: String(onsenId), user_id: currentUser.id, visit_date: localTodayStr(), visit_hour: Number(hour),
        transport: tr.value, transport_other: null, crowd: vv.crowd, not_onsen: false, updated_at: new Date().toISOString()
      });
      if (error) throw error;
      vv.crowd = "";
      return "交通手段・混雑具合の投票も受け付けました。\n\n";
    } catch (e) {
      console.error(e);
      return `※ 交通手段・混雑具合を投票できませんでした：${e && e.message ? e.message : "不明なエラー"}\n\n`;
    }
  }

  // ---------------------------------------------------------
  // ✨ かんたん評価（3ページのポップアップ）
  //  1: 訪問日・時間帯・交通手段  2: 温泉の状態・特徴／混雑具合  3: 評価・感想・写真
  //  保存先：ratings（評価・感想）／onsen_visit_reports（訪問・交通手段・混雑）／onsen_spring_votes（色・匂い・感触）／onsen_photos（写真・審査待ち）
  // ---------------------------------------------------------
  const easy = { onsenId: null, name: "", page: 1, crowd: "", noSpring: false, rating: 0, photos: [], busy: false };


  // かんたん評価：文字入力中は背景を隠して全面表示にする
  (function easyKeyboardMode() {
    const isText = (el) => el && el.matches && el.matches("textarea, input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=button]):not([type=submit]):not([type=range]):not([type=file])");
    document.addEventListener("focusin", (e) => {
      const m = document.getElementById("easyRatingModal");
      if (m && isText(e.target) && m.contains(e.target)) {
        m.classList.add("kb-open");
        setTimeout(() => { try { e.target.scrollIntoView({ block: "center" }); } catch (_) {} }, 350);
      }
    });
    document.addEventListener("focusout", () => {
      setTimeout(() => {
        const m = document.getElementById("easyRatingModal");
        if (m && !isText(document.activeElement)) m.classList.remove("kb-open");
      }, 250);
    });
  })();

  // ピンチ操作による画面の拡大縮小を無効化（iPhone Safari は meta だけでは止まらないため）。地図の中だけは地図のピンチを使えるようにする
  (function lockPageZoom() {
    const inMap = (t) => t && t.closest && t.closest(".leaflet-container");
    ["gesturestart", "gesturechange", "gestureend"].forEach((n) => {
      document.addEventListener(n, (e) => e.preventDefault(), { passive: false }); // 地図（Leaflet）はgestureではなくtouchイベントで動くので、止めても地図のピンチは使える
    });
    document.addEventListener("touchmove", (e) => {
      if (e.touches && e.touches.length > 1) e.preventDefault();
    }, { passive: false });
    let lastEnd = 0;
    document.addEventListener("touchend", (e) => {
      const now = Date.now();
      if (now - lastEnd < 300 && !inMap(e.target) && !(e.target.closest && e.target.closest("input, textarea, select, .wheel-overlay"))) e.preventDefault(); // ダブルタップ拡大の防止
      lastEnd = now;
    }, { passive: false });
  })();
  function easyEl() { return $("easyRatingModal"); }
  // マイページ・ご意見BOX・編集画面など、ポップアップ（modal-open）が開いている間は、背面のページをすべて固定する
  new MutationObserver(() => {
    if (document.body.classList.contains("modal-open")) lockPageScroll(); else unlockPageScroll();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  // ポップアップ表示中は、背面のページが動かないように固定する（iPhoneのSafariでも動かない方式）
  let easyScrollY = 0;
  function lockPageScroll() {
    if (document.body.dataset.pageLocked) return;
    easyScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    document.body.dataset.pageLocked = "1";
    Object.assign(document.body.style, { position: "fixed", top: `-${easyScrollY}px`, left: "0", right: "0", width: "100%" });
  }
  function unlockPageScroll() {
    if (!document.body.dataset.pageLocked) return;
    delete document.body.dataset.pageLocked;
    Object.assign(document.body.style, { position: "", top: "", left: "", right: "", width: "" });
    window.scrollTo(0, easyScrollY);
  }
  function easyShowError(msg) {
    const box = easyEl()?.querySelector(`.easy-page[data-page="${easy.page}"] .easy-error`);
    if (!box) return;
    box.textContent = msg || "";
    box.classList.toggle("hidden", !msg);
  }
  function easyGoPage(n) {
    easy.page = n;
    easyEl()?.querySelectorAll(".easy-page").forEach((p) => p.classList.toggle("hidden", Number(p.dataset.page) !== n));
    easyEl()?.querySelectorAll("#easySteps span").forEach((s) => {
      s.classList.toggle("on", Number(s.dataset.step) === n);
      s.classList.toggle("done", Number(s.dataset.step) < n);
    });
    $("easySteps")?.classList.toggle("hidden", n === 4);
    easyShowError("");
    const dlg = easyEl()?.querySelector(".dialog");
    if (dlg) dlg.scrollTop = 0;
  }

  function easyBuildSpringBox() {
    const box = $("easySpringBox");
    if (!box || box.dataset.built) return;
    box.dataset.built = "1";
    const groups = [
      ["springColor", "💧 温泉の色", "easyColor", "その他の色"],
      ["springSmell", "👃 温泉の匂い", "easySmell", "その他の匂い"],
      ["springTexture", "🫧 温泉の肌触り", "easyTexture", "その他"]
    ];
    box.innerHTML = groups.map(([src, title, id, otherLabel]) => {
      const vals = [...document.querySelectorAll(`input[name="${src}"]`)].map((e) => e.value).filter((v) => v && v !== "__other");
      return `<div class="easy-group" data-group="${id}"><p class="field-title">${title} <em class="req">必須</em></p>
        <div class="easy-choices multi">${vals.map((v) => `<label><input type="checkbox" name="${id}" value="${escapeHtml(v)}">${escapeHtml(v)}</label>`).join("")}
        <label><input type="checkbox" name="${id}" value="__other" id="${id}OtherCheck">${otherLabel}</label></div>
        <textarea id="${id}Other" class="auto-grow hidden" rows="1" placeholder="その他の内容を入力（複数は「、」で区切る）"></textarea></div>`;
    }).join("");
  }

  function easyResetForm() {
    easy.crowd = ""; easy.noSpring = false; easy.rating = 0;
    easy.photos.forEach((p) => URL.revokeObjectURL(p.url)); easy.photos = [];
    const m = easyEl();
    if (!m) return;
    m.querySelectorAll("input[type=checkbox], input[type=radio]").forEach((e) => { e.checked = false; });
    m.querySelectorAll("textarea").forEach((t) => { t.value = ""; });
    m.querySelectorAll("#easyTransportOther, #easyColorOther, #easySmellOther, #easyTextureOther").forEach((t) => t.classList.add("hidden"));
    ["easyVisitYear", "easyVisitMonth", "easyVisitDay", "easyVisitHour"].forEach((id) => { if ($(id)) $(id).value = ""; });
    if ($("easyPhotoFile")) $("easyPhotoFile").value = "";
    easyRenderStatic();
    refreshWheelFields();
  }

  function easyRenderStatic() {
    $("easyCrowd")?.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.crowd === easy.crowd));
    const ns = $("easyNoSpring");
    if (ns) { ns.classList.toggle("on", easy.noSpring); ns.setAttribute("aria-pressed", String(easy.noSpring)); }
    $("easySpringBox")?.classList.toggle("easy-disabled", easy.noSpring);
    $("easyStars")?.setAttribute("data-rating", String(easy.rating));
    $("easyStars")?.querySelectorAll(".rating-star").forEach((s) => s.classList.toggle("filled", Number(s.dataset.star) <= easy.rating));
    $("easyPhotoPreview").innerHTML = easy.photos.map((p, i) => `<div class="photo-preview-item"><img src="${p.url}" alt="選んだ写真 ${i + 1}"><button type="button" class="photo-preview-remove" data-easy-photo-remove="${i}" aria-label="この写真を外す">✕</button></div>`).join("");
    $("easyPhotoAgree")?.classList.toggle("hidden", !easy.photos.length);
  }

  function easyCollectSpring() {
    const out = {};
    [["color", "easyColor"], ["smell", "easySmell"], ["texture", "easyTexture"]].forEach(([kind, id]) => {
      const vals = [];
      document.querySelectorAll(`input[name="${id}"]:checked`).forEach((el) => {
        if (el.value === "__other") String($(`${id}Other`)?.value || "").split(/[、,，\n]/).map((x) => x.trim().slice(0, 30)).filter(Boolean).forEach((x) => vals.push(x));
        else vals.push(el.value);
      });
      out[kind] = [...new Set(vals)];
    });
    return out;
  }

  function easyValidate(page) {
    if (page === 1) {
      if (!$("easyVisitYear").value || !$("easyVisitMonth").value || !$("easyVisitDay").value) return "訪問日を選んでください。";
      const d = new Date(Number($("easyVisitYear").value), Number($("easyVisitMonth").value) - 1, Number($("easyVisitDay").value));
      if (d.getTime() > Date.now()) return "訪問日に未来の日付は選べません。";
      if ($("easyVisitHour").value === "") return "訪問した時間帯を選んでください。";
      const tr = document.querySelector('input[name="easyTransport"]:checked');
      if (!tr) return "施設までの交通手段を選んでください。";
      if (tr.value === "その他" && !$("easyTransportOther").value.trim()) return "その他の交通手段を入力してください。";
    }
    if (page === 2) {
      if (!easy.noSpring) {
        const s = easyCollectSpring();
        const kinds = { color: "温泉の色", smell: "温泉の匂い", texture: "温泉の肌触り" };
        for (const [k, label] of Object.entries(kinds)) {
          if (!s[k].length) return `「${label}」を1つ以上選んでください。温泉がない施設の場合は「温泉施設ではない」を押してください。`;
        }
      }
      if (!easy.crowd) return "混雑具合を選んでください。";
    }
    if (page === 3) {
      if (!easy.rating) return "星の数（評価）を選んでください。";
      if (easy.photos.length && !($("easyAgree1").checked && $("easyAgree2").checked && $("easyAgree3").checked)) return "写真を投稿するには、3つの確認事項すべてにチェックしてください。";
    }
    return "";
  }

  // ---- 訪問投稿（交通手段・混雑度）：同じ日でも時間帯が違えば別の投稿として残す ----
  // 保存の一意キーは (施設, ユーザー, 訪問日, 時間帯)。SQL未実行の環境では従来の (施設, ユーザー, 訪問日) で保存する
  async function upsertVisitReport(row) {
    let res = await supabaseClient.from("onsen_visit_reports").upsert(row, { onConflict: "onsen_id,user_id,visit_date,visit_hour" });
    if (res.error && /no unique|exclusion constraint|ON CONFLICT/i.test(res.error.message || "")) {
      res = await supabaseClient.from("onsen_visit_reports").upsert(row, { onConflict: "onsen_id,user_id,visit_date" });
    }
    return res;
  }
  // 上書きになる投稿が既にあるかを調べ、確認が必要な項目の説明を返す
  async function findVisitConflict(onsenId, date, hour) {
    try {
      const { data } = await supabaseClient.from("onsen_visit_reports").select("visit_hour").eq("onsen_id", String(onsenId)).eq("user_id", currentUser.id).eq("visit_date", date);
      if (!Array.isArray(data) || !data.length) return "";
      const same = data.some((r) => Number(r.visit_hour) === Number(hour));
      if (same) return `${date.replace(/-/g, "/")} の ${hour}時台の訪問投稿（交通手段・混雑度）`;
      return "";
    } catch (e) { return ""; }
  }
  async function findRatingConflict(onsenId, rating, impressionText) {
    try {
      const { data } = await supabaseClient.from("ratings").select("rating, impression").eq("onsen_id", String(onsenId)).eq("user_id", currentUser.id).maybeSingle();
      if (!data) return [];
      const out = [];
      if (data.rating != null && Number(data.rating) !== Number(rating)) out.push(`評価（★${data.rating} → ★${rating}）`);
      if (impressionText && data.impression && data.impression.trim() !== impressionText.trim()) out.push("感想");
      return out;
    } catch (e) { return []; }
  }
  async function easySubmit() {
    if (easy.busy) return;
    if (!supabaseClient) { easyShowError("現在この機能は利用できません（データベースに接続できません）。"); return; }
    if (!(await ensureUser())) { easyShowError("送信できませんでした。通信状態を確認するか、ログインしてからお試しください。" + anonHint()); return; }
    const id = String(easy.onsenId);
    {
      const d = `${$("easyVisitYear").value}-${String($("easyVisitMonth").value).padStart(2, "0")}-${String($("easyVisitDay").value).padStart(2, "0")}`;
      const items = await findRatingConflict(id, easy.rating, $("easyImpression").value);
      const v = await findVisitConflict(id, d, $("easyVisitHour").value);
      if (v) items.push(v);
      if (items.length && !window.confirm(`すでに投稿した内容があります。\n\n${items.map((t) => `・${t}`).join("\n")}\n\nこの内容を、今回の投稿で上書きしますか？\n（キャンセルすると送信しません）`)) return;
    }
    easy.busy = true;
    const btn = $("easySubmit");
    if (btn) { btn.disabled = true; btn.textContent = "送信中…"; }
    const failed = [];
    const yyyy = $("easyVisitYear").value, mm = String($("easyVisitMonth").value).padStart(2, "0"), dd = String($("easyVisitDay").value).padStart(2, "0");
    const tr = document.querySelector('input[name="easyTransport"]:checked').value;
    const spring = easyCollectSpring();

    // ① 評価・感想
    try {
      const row = { onsen_id: id, user_id: currentUser.id, rating: easy.rating, display_name: currentUser.user_metadata?.display_name || currentUser.email || "名無しさん", updated_at: new Date().toISOString() };
      const text = $("easyImpression").value.trim();
      if (text) row.impression = text;
      const { error } = await supabaseClient.from("ratings").upsert(row, { onConflict: "onsen_id,user_id" });
      if (error) throw error;
      myCurrentRating = easy.rating;
      loadRatingSummary();
    } catch (e) { failed.push("評価・感想"); console.error(e); }

    // ② 訪問情報（訪問日・時間帯・交通手段・混雑具合）
    try {
      const { error } = await upsertVisitReport({
        onsen_id: id, user_id: currentUser.id, visit_date: `${yyyy}-${mm}-${dd}`, visit_hour: Number($("easyVisitHour").value),
        transport: tr, transport_other: tr === "その他" ? $("easyTransportOther").value.trim().slice(0, 60) : null,
        crowd: easy.crowd, not_onsen: easy.noSpring, updated_at: new Date().toISOString()
      });
      if (error) throw error;
    } catch (e) { failed.push("訪問情報・混雑具合"); console.error(e); }

    // ③ 温泉の色・匂い・感触（1人1投稿：自分の前回の回答は新しい選択で置き換え）
    if (!easy.noSpring) {
      try {
        const { data: mine, error: e0 } = await supabaseClient.from("onsen_spring_votes").select("kind, value").eq("onsen_id", id).eq("user_id", currentUser.id);
        if (e0) throw e0;
        for (const kind of ["color", "smell", "texture"]) {
          for (const old of (mine || []).filter((r) => r.kind === kind && !spring[kind].includes(r.value))) {
            const { error } = await supabaseClient.from("onsen_spring_votes").delete().eq("onsen_id", id).eq("user_id", currentUser.id).eq("kind", kind).eq("value", old.value);
            if (error) throw error;
          }
          for (const v of spring[kind]) {
            const { error } = await supabaseClient.from("onsen_spring_votes").upsert({ onsen_id: id, user_id: currentUser.id, kind, value: v, updated_at: new Date().toISOString() }, { onConflict: "onsen_id,user_id,kind,value" });
            if (error) throw error;
          }
        }
        delete springVoteCache[id];
      } catch (e) { failed.push("温泉の色・匂い・感触"); console.error(e); }
    }

    // ④ 写真（審査待ちとして投稿）
    let photoDone = 0;
    for (const p of easy.photos.slice()) {
      try {
        const blob = await compressImageFile(p.file);
        const uid = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
        const path = `${currentUser.id}/${uid}.jpg`;
        const up = await supabaseClient.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
        if (up.error) throw up.error;
        const ins = await supabaseClient.from("onsen_photos").insert({ onsen_id: id, user_id: currentUser.id, storage_path: path, status: "pending" });
        if (ins.error) { await supabaseClient.storage.from(PHOTO_BUCKET).remove([path]); throw ins.error; }
        photoDone++;
        URL.revokeObjectURL(p.url); easy.photos.splice(easy.photos.indexOf(p), 1);
      } catch (e) { failed.push("写真（審査待ちが10枚までなど）"); console.error(e); break; }
    }

    easy.busy = false;
    if (btn) { btn.disabled = false; btn.textContent = "送信する"; }
    const note = $("easyResultNote");
    if (failed.length) {
      note.textContent = `一部を保存できませんでした：${failed.join("、")}。もう一度「戻る」から送信し直すか、時間をおいてお試しください。`;
      if (failed.length >= 2 || failed[0] === "評価・感想") { easyShowError(note.textContent); return; }
    } else {
      note.textContent = photoDone ? `写真は管理者が確認したあとに掲載されます。` : "";
    }
    easyGoPage(4);
    if (!failed.length) {
      // 次に開いたときは空の状態から始める
      const keepId = easy.onsenId; easyResetForm(); easy.onsenId = keepId;
      if (document.getElementById("onsenReviewsList")) loadOnsenReviews(id);
    }
  }

  async function openEasyRating(item) {
    if (!item || item.id == null) return;
    if (!supabaseClient) { alert("現在この機能は利用できません（データベースに接続できません）。"); return; }
    // ログイン不要：送信時に匿名ユーザーを自動作成する
    easyBuildSpringBox();
    if (String(easy.onsenId) !== String(item.id)) { easyResetForm(); easy.onsenId = item.id; easyGoPage(1); }
    else if (easy.page === 4) easyGoPage(1);
    $("easyTarget").textContent = `「${item.name || "この施設"}」の評価`;
    const ym = $("easyVisitYear"); if (ym) { /* 年の選択範囲を直近に */ }
    easyRenderStatic();
    refreshWheelFields();
    const m = easyEl();
    m.classList.remove("hidden"); m.setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");
    lockPageScroll();
  }

  function closeEasyRating() {
    const m = easyEl();
    if (!m) return;
    m.classList.add("hidden"); m.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
    unlockPageScroll();
  }

  function setupEasyRating() {
    const m = easyEl();
    if (!m) return;
    easyBuildSpringBox();
    m.addEventListener("click", (event) => {
      const t = event.target;
      const nav = t.closest("[data-easy]");
      if (nav) {
        const act = nav.dataset.easy;
        if (act === "close") closeEasyRating();
        else if (act === "back") easyGoPage(Math.max(1, easy.page - 1));
        else if (act === "next") { const err = easyValidate(easy.page); if (err) easyShowError(err); else easyGoPage(easy.page + 1); }
        else if (act === "submit") { const err = easyValidate(3); if (err) easyShowError(err); else easySubmit(); }
        return;
      }
      if (t.closest("#easyClose")) { closeEasyRating(); return; }
      const crowd = t.closest("#easyCrowd button");
      if (crowd) { easy.crowd = crowd.dataset.crowd; easyRenderStatic(); easyShowError(""); return; }
      if (t.closest("#easyNoSpring")) { easy.noSpring = !easy.noSpring; easyRenderStatic(); easyShowError(""); return; }
      const star = t.closest("#easyStars .rating-star");
      if (star) { easy.rating = Number(star.dataset.star); easyRenderStatic(); easyShowError(""); return; }
      const rm = t.closest("[data-easy-photo-remove]");
      if (rm) { const p = easy.photos.splice(Number(rm.dataset.easyPhotoRemove), 1)[0]; if (p) URL.revokeObjectURL(p.url); easyRenderStatic(); return; }
      if (t.closest("#easyGoEdit")) { closeEasyRating(); $("detailEdit")?.click(); }
    });
    m.addEventListener("change", (event) => {
      const t = event.target;
      if (t.name === "easyTransport") $("easyTransportOther").classList.toggle("hidden", document.querySelector('input[name="easyTransport"]:checked')?.value !== "その他");
      if (t.id && t.id.endsWith("OtherCheck")) $(t.id.replace("Check", ""))?.classList.toggle("hidden", !t.checked);
      if (t.id === "easyPhotoFile") {
        Array.from(t.files || []).forEach((f) => {
          if (!/^image\//.test(f.type) || f.size > PHOTO_MAX_BYTES || easy.photos.length >= PHOTO_MAX_BATCH) return;
          if (easy.photos.some((p) => p.file.name === f.name && p.file.size === f.size && p.file.lastModified === f.lastModified)) return;
          easy.photos.push({ file: f, url: URL.createObjectURL(f) });
        });
        t.value = "";
        easyRenderStatic();
      }
      easyShowError("");
    });
    // 日付・時間のホイールで値が入ったら、エラー表示を消す
    m.addEventListener("input", () => easyShowError(""));
  }

  function openPhotoLightbox(url) {
    let box = document.getElementById("photoLightboxSolo");
    if (!box) {
      box = document.createElement("div");
      box.id = "photoLightboxSolo";
      box.className = "photo-lightbox";
      box.innerHTML = '<img alt="拡大した写真">';
      box.addEventListener("click", () => box.classList.add("hidden"));
      document.body.appendChild(box);
    }
    box.querySelector("img").src = url;
    box.classList.remove("hidden");
  }

  // 詳細画面の一番上に、掲載中の写真を1枚表示する
  async function loadDetailHeroPhoto(onsenId) {
    const box = $("detailHeroPhoto");
    if (!box || !supabaseClient || onsenId == null) return;
    try {
      const fetchPhotos = (cols) => supabaseClient
        .from("onsen_photos")
        .select(cols)
        .eq("onsen_id", String(onsenId))
        .eq("status", "approved")
        .order("approved_at", { ascending: false, nullsFirst: false })
        .limit(60);
      let { data, error } = await fetchPhotos("id, storage_path, like_count");
      if (error) ({ data, error } = await fetchPhotos("id, storage_path")); // いいね用の列がまだ無い場合
      if (error || !data || !data.length) return;
      window.__detailPhotos = data
        .map((p) => ({ id: p.id, url: photoPublicUrl(p.storage_path), likes: p.like_count || 0, liked: false }))
        .filter((p) => p.url);
      renderUserPhotoStrip();
      const url = photoPublicUrl(data[0].storage_path);
      if (!url) return;
      const img = new Image();
      img.alt = "施設の写真";
      img.decoding = "async";
      img.onload = () => {
        if (!document.body.contains(box)) return;
        box.innerHTML = "";
        box.appendChild(img);
        const cap = document.createElement("span");
        cap.className = "detail-hero-credit";
        cap.textContent = "📷 ユーザー投稿写真";
        box.appendChild(cap);
        box.classList.remove("hidden");
      };
      img.onerror = () => {};
      img.src = url;
    } catch (e) { /* 写真が出せなくても詳細画面はそのまま表示 */ }
  }


  // ---------------------------------------------------------
  // 「不明／あり／なし」の3択を、押すたびに切り替わるトグルボタンにする
  //   （料金・決済方法 〜 駐車場 タブ）。中身は元のラジオボタンのままなので、
  //   保存・読み込み・男女共通入力・条件表示は今まで通り動きます。
  // ---------------------------------------------------------
  const TRI_STATES = [
    { value: "不明", label: "🤷🏻‍♀️ 不明" },
    { value: "あり", label: "🙆🏻‍♀️ あり" },
    { value: "なし", label: "🙅🏻‍♀️ なし" }
  ];
  const TRI_TAB_ORDER = ["price", "onsen", "facility-male", "facility-female", "sauna-male", "sauna-female",
    "amenity-male", "amenity-female", "locker-male", "locker-female", "private", "toilet", "dining", "rest-massage", "rental-misc", "parking"];

  function refreshTriToggles() {
    document.querySelectorAll(".tri-opt").forEach((btn) => {
      const checked = document.querySelector(`input[type="radio"][name="${btn.dataset.triName}"]:checked`);
      const cur = checked ? checked.value : "不明";
      const on = btn.dataset.value === cur;
      if (btn.classList.contains("on") !== on) btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function initTriToggles() {
    TRI_TAB_ORDER.forEach((tab) => {
      document.querySelectorAll(`section[data-tab="${tab}"]`).forEach((section) => {
        const names = [...new Set([...section.querySelectorAll('input[type="radio"]')].map((r) => r.name))];
        names.forEach((name) => {
          const radios = [...section.querySelectorAll(`input[type="radio"][name="${name}"]`)];
          if (radios.length !== 3 || radios.map((r) => r.value).join("|") !== "不明|あり|なし") return;
          const box = radios[0].closest(".checks");
          if (!box || box.querySelectorAll('input[type="radio"]').length !== 3 || box.dataset.triDone) return;
          box.dataset.triDone = "1";
          box.classList.add("tri-source");
          const group = document.createElement("div");
          group.className = "tri-group";
          TRI_STATES.forEach((st, i) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "tri-opt";
            btn.dataset.triName = name;
            btn.dataset.value = st.value;
            btn.dataset.state = String(i);
            btn.textContent = st.label;
            group.appendChild(btn);
          });
          box.after(group);
        });
      });
    });
    document.addEventListener("click", (e) => {
      const btn = e.target.closest && e.target.closest(".tri-opt");
      if (!btn) return;
      const target = [...document.querySelectorAll(`input[type="radio"][name="${btn.dataset.triName}"]`)].find((r) => r.value === btn.dataset.value);
      if (!target) return;
      target.checked = true;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true })); // 男女共通入力・条件表示・下書き保存に知らせる
      refreshTriToggles();
    });
    // 元のラジオが画面操作以外（読み込み・リセット・共通入力）で変わった時も表示を合わせる
    document.addEventListener("change", (e) => { if (e.target && e.target.type === "radio") refreshTriToggles(); });
    refreshTriToggles();
  }

  function normalizeNameForMatch(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[\s　]+/g, "");
  }

  function findSimilarNamedOnsens(query) {
    const normalizedQuery = normalizeNameForMatch(query);
    if (normalizedQuery.length < 2 || !Array.isArray(window.__onsenData)) return [];

    return window.__onsenData
      .filter((item) => {
        const normalizedName = normalizeNameForMatch(item.name);
        if (!normalizedName) return false;
        return normalizedName.includes(normalizedQuery) || normalizedQuery.includes(normalizedName);
      })
      .slice(0, 5);
  }

  function renderDuplicateNameSuggestions(candidates) {
    const box = $("duplicateNameSuggestions");
    if (!box) return;

    if (!candidates.length) {
      box.classList.add("hidden");
      box.innerHTML = "";
      return;
    }

    box.innerHTML = `
      <p>もしかして…この施設ですか？</p>
      ${candidates
        .map(
          (item) =>
            `<button type="button" class="duplicate-suggestion-item" data-id="${escapeHtml(item.id ?? "")}">${escapeHtml(item.name || "名称未設定")}${item.prefecture ? `（${escapeHtml(item.prefecture)}${escapeHtml(item.area || "")}）` : ""}</button>`
        )
        .join("")}
      <button type="button" class="duplicate-suggestion-dismiss" id="dismissDuplicateSuggestions">いいえ、このまま新しく追加する</button>
    `;
    box.classList.remove("hidden");

    box.querySelectorAll(".duplicate-suggestion-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        box.classList.add("hidden");
        closeModal();
        location.hash = `#detail-${btn.dataset.id}`;
      });
    });
    $("dismissDuplicateSuggestions")?.addEventListener("click", () => {
      box.classList.add("hidden");
      box.innerHTML = "";
    });
  }

  // ---------------------------------------------------------
  // 「経路を確認する」でGoogleマップへ移動 → サイトに戻ってきたときに、かんたん評価をお願いするポップアップ
  // ---------------------------------------------------------
  const VISIT_PROMPT_KEY = "yunoVisitPrompt";
  const visitPromptEl = () => $("visitPromptModal");
  function maybeShowVisitPrompt() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(VISIT_PROMPT_KEY) || "null"); } catch (e) { data = null; }
    if (!data || !data.id) return;
    const age = Date.now() - Number(data.ts || 0);
    if (age > 24 * 3600 * 1000) { try { localStorage.removeItem(VISIT_PROMPT_KEY); } catch (e) {} return; }
    if (age < 8000) return; // まだ移動していない（すぐ戻ってきた）場合は出さない
    const m = visitPromptEl();
    if (!m || !m.classList.contains("hidden")) return;
    if (easyEl() && !easyEl().classList.contains("hidden")) return;
    try { localStorage.removeItem(VISIT_PROMPT_KEY); } catch (e) {}
    m.dataset.onsenId = String(data.id);
    $("visitPromptName").textContent = data.name || "この施設";
    m.classList.remove("hidden"); m.setAttribute("aria-hidden", "false");
  }
  function closeVisitPrompt() {
    const m = visitPromptEl();
    if (!m) return;
    m.classList.add("hidden"); m.setAttribute("aria-hidden", "true");
  }
  document.addEventListener("click", async (event) => {
    const route = event.target.closest && event.target.closest("a.card-action-route, a.detail-action-route");
    if (route && route.dataset.onsenId) {
      try { localStorage.setItem(VISIT_PROMPT_KEY, JSON.stringify({ id: route.dataset.onsenId, name: route.dataset.onsenName || "", ts: Date.now() })); } catch (e) {}
      return;
    }
    if (event.target.closest && event.target.closest("#visitPromptClose, #visitPromptX")) { closeVisitPrompt(); return; }
    if (event.target.closest && event.target.closest("#visitPromptGo")) {
      const id = visitPromptEl()?.dataset.onsenId;
      closeVisitPrompt();
      if (!id) return;
      const item = await fetchItemById(id);
      if (item) openEasyRating(item);
    }
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") maybeShowVisitPrompt(); });
  window.addEventListener("pageshow", () => setTimeout(maybeShowVisitPrompt, 300));
  window.addEventListener("focus", () => setTimeout(maybeShowVisitPrompt, 300));
  setTimeout(maybeShowVisitPrompt, 1500);

  async function showDetail(id) {
    const listView = $("listView");
    const detailView = $("detailView");
    if (!detailView) return;

    if (mapFullscreenActive) setMapFullscreen(false);

    listView?.classList.add("hidden");
    $("mapSection")?.classList.add("hidden");
    $("siteHeader")?.classList.add("hidden");
    $("heroSection")?.classList.add("hidden");
    $("homeScrollToTopButton")?.classList.add("hidden");
    $("areasView")?.classList.add("hidden");
    $("dayTripsView")?.classList.add("hidden");
    detailView.classList.remove("hidden");
    detailView.innerHTML = `<div class="detail-empty">読み込んでいます…</div>`;
    window.scrollTo(0, 0);

    const item = await fetchItemById(id);

    if (!item) {
      detailView.innerHTML = `
        <div class="detail-empty">
          この温泉は見つかりませんでした。
          <p><button type="button" id="detailBack" class="detail-back">← 一覧に戻る</button></p>
        </div>
      `;
      $("detailBack")?.addEventListener("click", () => {
        location.hash = "";
      });
      return;
    }

    window.__detailPhotos = [];
    detailView.innerHTML = renderDetailHTML(item);
    rowizeLabelValue(detailView);
    // 中身が空の色付き枠が空白として残らないようにする
    detailView.querySelectorAll(".sect-box").forEach((box) => {
      if (!box.textContent.trim() && !box.querySelector("img,a,button,input")) box.remove();
    });
    decorateTriValues(detailView);
    mergeCommonGender(detailView);
    // 家族・貸切風呂タブは、その施設に家族風呂・貸切風呂がある場合だけ表示する
    {
      const shapes = [...(Array.isArray(item.bath_shape_male) ? item.bath_shape_male : []), ...(Array.isArray(item.bath_shape_female) ? item.bath_shape_female : [])];
      const hasPrivate =
        shapes.includes("家族風呂") || shapes.includes("貸切風呂") ||
        (item.private_bath_count != null && item.private_bath_count !== "" && item.private_bath_count !== "不明") ||
        (Array.isArray(item.private_bath_fees) && item.private_bath_fees.length > 0) ||
        (Array.isArray(item.private_bath_types) && item.private_bath_types.some((t) => t && (t.name || t.shape || t.mural))) ||
        item.private_bath_capacity != null || Boolean(item.private_bath_note);
      if (!hasPrivate) {
        detailView.querySelector('#detailTabBar [data-tab-target="private"]')?.remove();
        detailView.querySelector('.detail-section[data-tab="private"]')?.remove();
        detailView.querySelectorAll('[data-jump-tab="private"]').forEach((b) => (b.closest(".detail-jump") || b).remove());
      }
    }
    loadOnsenReviews(item.id);
    loadDetailHeroPhoto(item.id);
    hydrateSpringVotes(item);
    hydrateVisitStats(item.id);
    document.addEventListener("click", (e) => {
      const like = e.target.closest && e.target.closest("#userPhotoStrip .photo-like");
      if (like) { togglePhotoLike(like); return; }
      const img = e.target.closest && e.target.closest("#userPhotoStrip .photo-strip-img, .note-img");
      if (img) openPhotoLightbox(img.dataset.url);
    });

    document.querySelectorAll("#detailTabBar .tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchDetailTab(btn.dataset.tabTarget, { keepPosition: true }));
    });
    switchDetailTab("basic");
    detailView.querySelectorAll("[data-jump-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchDetailTab(btn.dataset.jumpTab);
        const bar = $("detailTabBar");
        if (bar) window.scrollTo({ top: Math.max(0, bar.getBoundingClientRect().top + window.scrollY - 8), behavior: "smooth" });
      });
    });

    $("detailBack")?.addEventListener("click", () => {
      location.hash = "";
    });

    $("detailEdit")?.addEventListener("click", async () => {
      editingId = item.id;

      const draft = getDraft();
      let resumed = false;

      if (draft && draft.mode === "edit" && String(draft.editingId) === String(item.id)) {
        const savedAtText = draft.savedAt
          ? new Date(draft.savedAt).toLocaleString("ja-JP")
          : "";
        const ok = confirm(
          `この施設について、入力途中の内容が残っています（${savedAtText}）。\n続きから編集を再開しますか？\n\n` +
          "「キャンセル」を押すと、この下書きは削除されます。"
        );
        if (ok) {
          resetForm();
          populateForm(draft.data);
          resumed = true;
        } else {
          clearDraft();
        }
      }

      // 編集画面に切り替わるまでの間、「ロード中」を表示する（先に画面へ描画させてから重い処理を行う）
      setPageLoading(true);
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
      try {
      if (!resumed) {
        resetForm();
        populateForm(item);
      }

      const modal = $("modal");
      if (modal) {
        modal.classList.remove("hidden");
        modal.setAttribute("aria-hidden", "false");
        document.body.classList.add("modal-open");
      }
      switchFormTab(resumed ? draft.activeTab || "basic" : "basic");
      loadMySpringVotes(item.id);

      const titleEl = $("modalTitle");
      if (titleEl) titleEl.textContent = "温泉を編集";

      loadMyRatingForOnsen(item.id);

      const submitButton = document.querySelector('#form button[type="submit"]');
      if (submitButton) submitButton.textContent = "更新する";
      } finally {
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
        setPageLoading(false);
      }
    });

    $("detailEasyRate")?.addEventListener("click", () => openEasyRating(item));

    $("detailShare")?.addEventListener("click", async () => {
      const shareData = {
        title: item.name || "ゆのしるべ",
        text: `${item.name || "温泉情報"}の詳細ページ`,
        url: location.href
      };

      if (navigator.share) {
        try {
          await navigator.share(shareData);
        } catch (error) {
          // ユーザーによるキャンセル等は無視
        }
        return;
      }

      try {
        await navigator.clipboard.writeText(location.href);
        alert("リンクをコピーしました。");
      } catch (error) {
        console.error("共有リンクのコピーに失敗:", error);
      }
    });

    $("detailReport")?.addEventListener("click", () => {
      if ($("reportModalTarget")) {
        $("reportModalTarget").textContent = `「${item.name || "この施設"}」について報告します。`;
      }
      $("reportModal")?.classList.remove("hidden");
      $("reportModal")?.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");

      const submitHandler = async () => {
        if (!supabaseClient) {
          alert("現在この機能は利用できません（Supabase未設定）。");
          return;
        }
        const btn = $("reportSubmit");
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = "送信中…";
        try {
          const { error } = await supabaseClient.from("reports").insert([
            {
              onsen_id: String(item.id).startsWith("local-") ? null : item.id,
              onsen_name: item.name || null,
              reason: value("reportReason"),
              message: value("reportMessage").trim() || null
            }
          ]);
          if (error) throw error;
          closeReportModal();
          alert("報告を送信しました。ご協力ありがとうございます。");
        } catch (error) {
          alert(`送信できませんでした。\n\n詳細：${error.message || "不明なエラー"}`);
        } finally {
          btn.disabled = false;
          btn.textContent = originalText;
        }
      };

      function closeReportModal() {
        $("reportModal")?.classList.add("hidden");
        $("reportModal")?.setAttribute("aria-hidden", "true");
        document.body.classList.remove("modal-open");
        if ($("reportMessage")) $("reportMessage").value = "";
        $("reportSubmit")?.removeEventListener("click", submitHandler);
        $("reportClose")?.removeEventListener("click", closeReportModal);
        $("reportCancel")?.removeEventListener("click", closeReportModal);
      }

      $("reportSubmit")?.addEventListener("click", submitHandler);
      $("reportClose")?.addEventListener("click", closeReportModal);
      $("reportCancel")?.addEventListener("click", closeReportModal);
    });
  }

  // まとめページ用：施設分類バッジ（露天風呂・家族風呂・ｻｳﾅ・水風呂・お食事処・売店ｺｰﾅｰ・ｺｲﾝﾗﾝﾄﾞﾘｰ の順）
  const SUMMARY_CATEGORY_BADGES = [
    ["露天風呂", "♨️ 露天風呂"],
    ["家族風呂", "👨‍👩‍👦 家族風呂"],
    ["サウナ", "🧖‍♀️ サウナ"],
    ["水風呂", "💧 水風呂"],
    ["お食事処", "🍴 お食事処"],
    ["売店コーナー", "🛍 売店ｺｰﾅｰ"],
    ["コインランドリー", "🧺 ｺｲﾝﾗﾝﾄﾞﾘｰ"]
  ];
  function summaryCategoryBadgesHtml(item) {
    const tags = SUMMARY_CATEGORY_BADGES.filter(([cat]) => FACILITY_CATEGORY_MATCHERS[cat]?.(item));
    return tags.length ? `<div class="card-category-tags summary-cat-tags">${tags.map(([, label]) => `<span class="badge">${escapeHtml(label)}</span>`).join("")}</div>` : "";
  }

  function renderAreaFacilityCard(item, extraButtonHtml = "", detailButtonLabel = "温泉詳細", opts = {}) {
    const { outlineStyle, badgesHtml } = getUsageBadgesAndOutline(item);
    const status = getOpenStatus(item);
    const hoursText = item.is_24_hours
      ? "24時間営業"
      : item.open_time || item.close_time
      ? `${ft(item.open_time) || "?"} 〜 ${ft(item.close_time) || "?"}`
      : "";
    const closedDaysText = getClosedDayTags(item).join("・");
    const priceParts = Array.isArray(item.bath_fees)
      ? item.bath_fees
          .filter((f) => f.category && f.amount != null && f.amount !== "")
          .map((f) => `${f.category} ${f.amount}円`)
      : [];

    const priceLines = Array.isArray(item.bath_fees)
      ? item.bath_fees
          .filter((f) => f.category && f.amount != null && f.amount !== "")
          .slice(0, 3)
          .map((f) => `${f.category}\u00a0\u00a0${f.amount}円`)
      : [];

    return `
      <div class="area-facility-card" style="${outlineStyle}">
        ${badgesHtml}
        <div class="area-facility-card-body">
          <h3>${escapeHtml(item.name || "名称未設定")}</h3>
          <div class="card-badges">
            ${item.business_type ? renderBusinessTypeBadge(item.business_type) : ""}
            ${status ? `<span class="status-badge ${status.className}">${escapeHtml(status.label)}</span>` : ""}
          </div>
          ${opts.summary ? summaryCategoryBadgesHtml(item) : ""}
          ${hoursText ? `<p>🕒 営業時間：${escapeHtml(hoursText)}</p>` : ""}
          ${closedDaysText ? `<p>📅 定休日：${escapeHtml(closedDaysText)}</p>` : ""}
          ${opts.summary
            ? priceLines.length ? `<p class="card-price card-price-lines"><span class="cp-label">💰 料金：</span><span class="cp-lines">${priceLines.map((t) => `<span>${escapeHtml(t)}</span>`).join("")}</span></p>` : ""
            : priceParts.length ? `<p class="card-price">💰 料金：${escapeHtml(priceParts.join("　"))}</p>` : ""}
        </div>
        <button type="button" class="area-facility-detail-btn" data-id="${escapeHtml(item.id ?? "")}">${escapeHtml(detailButtonLabel)}</button>
        ${extraButtonHtml}
      </div>
    `;
  }

  // ---------------------------------------------------------
  // 温泉地まとめ：温泉地情報の選択肢・絞り込み条件
  // ---------------------------------------------------------
  const AREA_SPRING_TYPES = ["単純温泉", "塩化物泉", "炭酸水素塩泉", "硫酸塩泉", "二酸化炭素泉", "含鉄泉", "酸性泉", "含よう素泉", "硫黄泉", "放射能泉"];
  const AREA_INDICATION_GROUPS = [
    ["筋肉・関節等の痛み", ["筋肉痛", "関節痛", "神経痛", "腰痛", "四十肩・五十肩", "打撲・捻挫", "運動麻痺", "関節リウマチ", "関節拘縮"]],
    ["冷え・血行", ["冷え症", "血行促進", "慢性的な循環器系不全", "動脈硬化症", "高血圧"]],
    ["疲労・ストレス", ["疲労回復", "健康増進", "自律神経の調整", "病後回復期"]],
    ["こころ・睡眠", ["不眠症", "うつ状態"]],
    ["消化器系", ["胃腸機能の低下", "食欲不振", "慢性的な消化器症状", "痔疾"]],
    ["皮膚", ["乾燥肌", "やけど", "切り傷、擦り傷", "慢性的な皮膚疾患", "美肌効果", "アトピー皮膚炎"]],
    ["婦人系", ["月経に関連する症状", "慢性的な婦人系症状"]],
    ["呼吸器系", ["慢性的な呼吸器症状", "喘息疾患"]],
    ["代謝性系", ["痛風（高尿酸血症）", "糖尿病", "脂質異常症", "高コレステロール血症"]]
  ];
  const AREA_COLORS = ["無色透明", "白濁", "茶褐色", "赤褐色", "黄色・黄褐色", "緑色・緑白色", "青色・青白色", "灰色・灰白色", "黒色・黒褐色"];
  const AREA_TASTES = ["無味", "塩味", "苦味", "酸味", "甘味", "金気味（鉄の味）", "炭酸味"];
  const AREA_SMELLS = ["無臭", "硫黄臭", "鉄臭", "塩素・カルキ臭", "石油・アブラ臭", "土臭・泥臭", "草・モール臭", "磯の香り・海藻臭", "アンモニア臭", "薬品・消毒臭"];
  // 以前の表記（「…など」付き）で保存されているデータも、新しい表記として扱う
  const INDICATION_ALIASES = {
    "慢性的な婦人系症状など": "慢性的な婦人系症状",
    "慢性的な呼吸器症状など": "慢性的な呼吸器症状"
  };
  function normalizeIndications(list) {
    if (!Array.isArray(list)) return list;
    const out = [];
    list.forEach((v) => {
      const n = INDICATION_ALIASES[v] || v;
      if (!out.includes(n)) out.push(n);
    });
    return out;
  }

  // 温泉地ごとの「登録施設一覧」の表示順（同じ業態の中は、追加した順のまま）
  const AREA_FACILITY_TYPE_ORDER = [
    "日帰り温泉", "スーパー銭湯", "複合施設", "銭湯・公衆浴場", "温泉旅館", "ホテル",
    "サウナ施設", "プール施設", "アウトドア施設", "スポーツジム", "スパ施設", "その他"
  ];
  const AREA_FACILITY_TYPE_ALIASES = { "銭湯": "銭湯・公衆浴場", "サウナ": "サウナ施設", "プール": "プール施設", "スパ": "スパ施設" };
  function areaFacilityTypeRank(type) {
    const t0 = String(type || "").trim();
    const t = AREA_FACILITY_TYPE_ALIASES[t0] || t0;
    const i = AREA_FACILITY_TYPE_ORDER.indexOf(t);
    // 自由入力の業態（カプセルホテルなど）は「その他」と同じ位置にまとめる
    return i >= 0 ? i : AREA_FACILITY_TYPE_ORDER.indexOf("その他");
  }

  const AREA_DRINKABLE_OPTIONS = ["飲用可", "一部飲用可", "飲用不可"];
  const AREA_DRINKABLE_LABEL = { "飲用可": "🙆🏻‍♀️ 飲用可", "一部飲用可": "⚠️ 一部飲用可", "飲用不可": "🙅🏻‍♀️ 飲用不可" };
  const AREA_DRINKABLE_CLS = { "飲用可": "dk-blue", "一部飲用可": "dk-yellow", "飲用不可": "dk-red" };
  const AREAS_TEMP_RANGE = { min: 30, max: 100, step: 1 };
  const AREAS_PH_RANGE = { min: 4, max: 10, step: 0.1 };

  function emptyAreasFilterState() {
    return {
      prefectures: [], cities: [],
      springTypes: [], indications: [], colors: [], tastes: [], smells: [],
      tempLo: AREAS_TEMP_RANGE.min, tempHi: AREAS_TEMP_RANGE.max,
      phLo: AREAS_PH_RANGE.min, phHi: AREAS_PH_RANGE.max,
      drinkable: []
    };
  }

  function areasFilterIsActive(st) {
    return (
      st.prefectures.length > 0 || st.cities.length > 0 ||
      st.springTypes.length > 0 || st.indications.length > 0 ||
      st.colors.length > 0 || st.tastes.length > 0 || st.smells.length > 0 ||
      st.drinkable.length > 0 ||
      st.tempLo > AREAS_TEMP_RANGE.min || st.tempHi < AREAS_TEMP_RANGE.max ||
      st.phLo > AREAS_PH_RANGE.min + 1e-9 || st.phHi < AREAS_PH_RANGE.max - 1e-9
    );
  }

  function areaNumberOrNull(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  // 温泉地の「下限〜上限」。片方だけ入っている場合は、その値だけの範囲として扱う
  function areaRangeOf(area, minKey, maxKey) {
    const lo = areaNumberOrNull(area[minKey]);
    const hi = areaNumberOrNull(area[maxKey]);
    if (lo === null && hi === null) return null;
    return [lo ?? hi, hi ?? lo];
  }

  function areaMatchesFilter(area, st) {
    if (st.prefectures.length && !st.prefectures.includes(area.prefecture || "")) return false;
    if (st.cities.length && !st.cities.includes(area.area || "")) return false;

    const anyOf = (selected, values) =>
      !selected.length || (Array.isArray(values) && selected.some((v) => values.map(normSpringVal).includes(v)));
    if (!anyOf(st.springTypes, area.spring_types)) return false;
    if (!anyOf(st.indications, area.indications)) return false;
    if (!anyOf(st.colors, area.spring_colors)) return false;
    if (!anyOf(st.tastes, area.spring_tastes)) return false;
    if (!anyOf(st.smells, area.spring_smells)) return false;
    if (st.drinkable.length && !st.drinkable.includes(area.drinkable)) return false;

    // 泉温：スライダーの端（30℃以下／100℃以上）は「その方向に上限・下限なし」
    if (st.tempLo > AREAS_TEMP_RANGE.min || st.tempHi < AREAS_TEMP_RANGE.max) {
      const r = areaRangeOf(area, "spring_temp_min", "spring_temp_max");
      if (!r) return false;
      const lo = st.tempLo > AREAS_TEMP_RANGE.min ? st.tempLo : -Infinity;
      const hi = st.tempHi < AREAS_TEMP_RANGE.max ? st.tempHi : Infinity;
      if (r[1] < lo - 1e-9 || r[0] > hi + 1e-9) return false;
    }
    // pH
    if (st.phLo > AREAS_PH_RANGE.min + 1e-9 || st.phHi < AREAS_PH_RANGE.max - 1e-9) {
      const r = areaRangeOf(area, "spring_ph_min", "spring_ph_max");
      if (!r) return false;
      const lo = st.phLo > AREAS_PH_RANGE.min + 1e-9 ? st.phLo : -Infinity;
      const hi = st.phHi < AREAS_PH_RANGE.max - 1e-9 ? st.phHi : Infinity;
      if (r[1] < lo - 1e-9 || r[0] > hi + 1e-9) return false;
    }
    return true;
  }

  // ---------------------------------------------------------
  // 温泉地情報（各温泉地のボックスに表示）
  // ---------------------------------------------------------
  function areaTagList(values, other) {
    const list = Array.isArray(values) ? values.map(normSpringVal) : [];
    if (other && String(other).trim()) list.push(String(other).trim());
    return list;
  }

  // pH値は小数第1位まで、第2位まで入力されている場合は第2位まで表示する
  function areaPhText(n) {
    const decimals = (String(n).split(".")[1] || "").length;
    return Number(n).toFixed(Math.min(2, Math.max(1, decimals)));
  }

  function areaRangeText(minV, maxV, unit, digits, minUnknown) {
    const lo = areaNumberOrNull(minV);
    const hi = areaNumberOrNull(maxV);
    const fmt = (n) => (digits === "ph" ? areaPhText(n) : digits ? Number(n).toFixed(digits) : String(n));
    // 下限が「不詳」のとき：上限だけ分かっていれば「不詳〜65℃」、何も分からなければ「不詳」
    if (minUnknown) return hi !== null ? `不詳〜${fmt(hi)}${unit}` : "不詳";
    if (lo === null && hi === null) return "";
    if (lo !== null && hi !== null && lo !== hi) return `${fmt(lo)}〜${fmt(hi)}${unit}`;
    return `${fmt(lo ?? hi)}${unit}`;
  }

  function linkifyAreaText(text) {
    let html = escapeHtml(String(text || "").trim());
    html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
    html = html.replace(/(^|[^\d-])(0\d{1,4}-\d{1,4}-\d{3,4})(?!\d)/g, '$1<a href="tel:$2">$2</a>');
    return html.replace(/\n/g, "<br>");
  }

  function renderAreaInfoHtml(area) {
    const tagsHtml = (list) =>
      `<div class="area-info-tags">${list.map((t) => `<span class="area-info-tag">${escapeHtml(t)}</span>`).join("")}</div>`;
    const row = (label, inner) => `<div class="area-info-row"><dt>${label}</dt><dd>${inner}</dd></div>`;
    const rows = [];

    // 左に項目名、右に内容を、1項目1行で表示する
    const line = (label, inner) => `<div class="area-info-line"><span class="area-info-line-label">${label}</span><span class="area-info-line-value">${inner}</span></div>`;

    const types = areaTagList(area.spring_types, area.spring_type_other);
    if (types.length) rows.push(line("♨️ 泉質", tagsHtml(types)));

    const indications = areaTagList(area.indications, area.indications_other);
    if (indications.length) rows.push(row("✨ 適応症・効能", tagsHtml(indications)));

    const colors = areaTagList(area.spring_colors, area.spring_color_other);
    const tastes = areaTagList(area.spring_tastes, area.spring_taste_other);
    const smells = areaTagList(area.spring_smells, area.spring_smell_other);
    if (colors.length) rows.push(line("💧 温泉の色", tagsHtml(colors)));
    if (tastes.length) rows.push(line("😝 温泉の味", tagsHtml(tastes)));
    if (smells.length) rows.push(line("👃 温泉の匂い", tagsHtml(smells)));

    const temp = areaRangeText(area.spring_temp_min, area.spring_temp_max, "℃", 0, !!area.spring_temp_min_unknown);
    const ph = areaRangeText(area.spring_ph_min, area.spring_ph_max, "", "ph", !!area.spring_ph_min_unknown);
    if (temp) {
      const tv = area.spring_temp_min_unknown ? [areaNumberOrNull(area.spring_temp_max)] : [areaNumberOrNull(area.spring_temp_min), areaNumberOrNull(area.spring_temp_max)];
      rows.push(line("🌡 泉温", tempValueHtml(temp, tv)));
    }
    if (ph) {
      const los = [areaNumberOrNull(area.spring_ph_min), areaNumberOrNull(area.spring_ph_max)].filter((x) => x !== null);
      const lo = los.length ? Math.min(...los) : null, hi = los.length ? Math.max(...los) : null;
      const natures = [];
      [lo, hi].forEach((x) => { const n = x === null ? "" : phNatureOf(x); if (n && !natures.includes(n)) natures.push(n); });
      natures.sort((p, q) => SPRING_PH_NATURES.indexOf(p) - SPRING_PH_NATURES.indexOf(q));
      const chips = natures.map(phChip).join('<span class="ph-sep">〜</span>');
      rows.push(line("🚰 pH値", `<span class="ph-wrap"><span class="ph-num">${escapeHtml(ph)}</span><span class="ph-chips">${chips}</span></span>`));
    }

    const count = areaNumberOrNull(area.source_count);
    if (area.source_count_unknown) rows.push(line("♨️ 源泉数", "不詳"));
    else if (count !== null) rows.push(line("♨️ 源泉数", `<span class="ph-num">${escapeHtml(String(count))}本</span>`));
    if (AREA_DRINKABLE_OPTIONS.includes(area.drinkable)) rows.push(line("🚰 飲用可否", `<span class="usage-chip dk-chip ${AREA_DRINKABLE_CLS[area.drinkable]}">${escapeHtml(AREA_DRINKABLE_LABEL[area.drinkable])}</span>`));

    if (area.contact_info && String(area.contact_info).trim()) rows.push(row("📞 お問い合わせ先", linkifyAreaText(area.contact_info)));

    if (!rows.length) return "";
    return `<div class="area-info-box"><h4 class="area-info-heading">♨️ 温泉地情報</h4><dl class="area-info-list">${rows.join("")}</dl></div>`;
  }

  // 温泉地画面：開いている地方区分が画面の上にはみ出したら、その見出しを一番上に固定表示する。
  // 固定表示を押すと折りたたみ、開く前のスクロール位置に戻す。
  let areaStickyTarget = null;
  function areaStickyBarEl() {
    let bar = $("areaStickyBar");
    if (!bar) {
      bar = document.createElement("button");
      bar.type = "button";
      bar.id = "areaStickyBar";
      bar.className = "area-sticky-bar hidden";
      bar.addEventListener("click", () => {
        const d = areaStickyTarget;
        if (!d) return;
        const saved = Number(d.dataset.openScrollY);
        d.open = false;
        bar.classList.add("hidden");
        areaStickyTarget = null;
        if (Number.isFinite(saved) && d.dataset.openScrollY !== undefined) {
          window.scrollTo(0, saved);
        } else {
          window.scrollTo(0, Math.max(0, d.getBoundingClientRect().top + window.scrollY - 8));
        }
        requestAnimationFrame(updateAreaStickyBar);
      });
      document.body.appendChild(bar);
    }
    return bar;
  }
  function updateAreaStickyBar() {
    const bar = areaStickyBarEl();
    const view = [$("areasView"), $("dayTripsView")].find((v) => v && !v.classList.contains("hidden")) || $("areasView");
    if (!view || view.classList.contains("hidden")) { bar.classList.add("hidden"); areaStickyTarget = null; return; }
    const barH = 44;
    let target = null;
    view.querySelectorAll("details.onsen-region-fold[open]").forEach((d) => {
      const s = d.querySelector("summary");
      if (!s) return;
      const sr = s.getBoundingClientRect(), dr = d.getBoundingClientRect();
      if (sr.top < 0 && dr.bottom > barH) target = d;
    });
    areaStickyTarget = target;
    if (!target) { bar.classList.add("hidden"); return; }
    {
      const lab = String(target.dataset.label || "");
      const sp = lab.indexOf(" ");
      bar.innerHTML = sp > 0
        ? `<span class="sticky-arrow">▼</span><span class="sticky-pref">${escapeHtml(lab.slice(0, sp))}</span>${escapeHtml(lab.slice(sp + 1))}`
        : `<span class="sticky-arrow">▼</span>${escapeHtml(lab)}`;
    }
    bar.classList.remove("hidden");
  }
  window.addEventListener("scroll", () => { if (areaStickyTarget || ($("areasView")?.classList.contains("hidden") === false || $("dayTripsView")?.classList.contains("hidden") === false)) updateAreaStickyBar(); }, { passive: true });
  window.addEventListener("hashchange", () => setTimeout(updateAreaStickyBar, 0));

  let areasPageData = [];
  let areasFilterState = emptyAreasFilterState();

  async function showAreasPage() {
    const listView = $("listView");
    const areasView = $("areasView");
    if (!areasView) return;

    if (mapFullscreenActive) setMapFullscreen(false);

    listView?.classList.add("hidden");
    $("mapSection")?.classList.add("hidden");
    $("siteHeader")?.classList.add("hidden");
    $("heroSection")?.classList.add("hidden");
    $("homeScrollToTopButton")?.classList.add("hidden");
    $("detailView")?.classList.add("hidden");
    $("dayTripsView")?.classList.add("hidden");
    areasView.classList.remove("hidden");
    areasView.innerHTML = `<div class="detail-empty">読み込んでいます…</div>`;
    window.scrollTo(0, 0);

    if (!supabaseClient) {
      areasView.innerHTML = `
        <div class="detail-toolbar"><button type="button" id="areasBack" class="detail-back">← 一覧に戻る</button></div>
        <div class="detail-empty">この機能はSupabase未設定のため利用できません。</div>
      `;
      $("areasBack")?.addEventListener("click", () => {
        location.hash = "";
      });
      return;
    }

    try {
      const { data: areas, error } = await supabaseClient
        .from("onsen_areas")
        .select("*")
        .order("display_order", { ascending: true });
      if (error) throw error;

      const facilityById = {};
      (window.__onsenData || []).forEach((f) => {
        facilityById[f.id] = f;
      });

      // 温泉地ごとに、実在する施設だけを紐づける
      areasPageData = (areas || [])
        .map((area) => ({
          ...area,
          indications: normalizeIndications(area.indications),
          // 業態の順（日帰り温泉 → スーパー銭湯 → …）に並べる。同じ業態の中は追加順のまま
          facilities: (area.facility_ids || [])
            .map((id) => facilityById[id])
            .filter(Boolean)
            .sort((x, y) => areaFacilityTypeRank(x.business_type) - areaFacilityTypeRank(y.business_type) || compareKana(x, y))
        }))
        .filter((area) => area.facilities.length);

      areasFilterState = emptyAreasFilterState();

      areasView.innerHTML = `
        <div class="detail-toolbar">
          <button type="button" id="areasBack" class="detail-back">← 一覧に戻る</button>
        </div>
        <div class="areas-page-body">
          <h1><span class="mk-orange">♨️ 各地の温泉地まとめ</span></h1>
          <button type="button" id="openAreasFilterButton" class="filter-open-button">🔎 温泉地を絞り込む</button>
          <p id="areasFilterStatus" class="detail-note-tight hidden"></p>
          <div id="areasContent"></div>
        </div>
      `;

      $("areasBack")?.addEventListener("click", () => {
        location.hash = "";
      });
      $("openAreasFilterButton")?.addEventListener("click", openAreasFilterModal);

      renderAreasPageContent();
    } catch (error) {
      console.error(error);
      areasView.innerHTML = `
        <div class="detail-toolbar"><button type="button" id="areasBack" class="detail-back">← 一覧に戻る</button></div>
        <div class="detail-empty">読み込みに失敗しました。</div>
      `;
      $("areasBack")?.addEventListener("click", () => {
        location.hash = "";
      });
    }
  }


  // ---------------------------------------------------------
  // 各地の日帰り温泉まとめ（管理者が登録した日帰り温泉を、都道府県 → 地方区分 → 市区町村でまとめて表示）
  // ---------------------------------------------------------
  async function showDayTripsPage() {
    const view = $("dayTripsView");
    if (!view) return;
    if (mapFullscreenActive) setMapFullscreen(false);
    $("listView")?.classList.add("hidden");
    $("mapSection")?.classList.add("hidden");
    $("siteHeader")?.classList.add("hidden");
    $("heroSection")?.classList.add("hidden");
    $("homeScrollToTopButton")?.classList.add("hidden");
    $("detailView")?.classList.add("hidden");
    $("areasView")?.classList.add("hidden");
    $("myPageListView")?.classList.add("hidden");
    view.classList.remove("hidden");
    view.innerHTML = `<div class="detail-empty">読み込んでいます…</div>`;
    window.scrollTo(0, 0);
    const back = () => { location.hash = ""; };
    const toolbar = `<div class="detail-toolbar"><button type="button" id="dayTripsBack" class="detail-back">← 一覧に戻る</button></div>`;
    if (!supabaseClient) {
      view.innerHTML = toolbar + `<div class="detail-empty">この機能はSupabase未設定のため利用できません。</div>`;
      $("dayTripsBack")?.addEventListener("click", back);
      return;
    }
    try {
      const { data: rows, error } = await supabaseClient.from("day_trip_spots").select("*");
      if (error) throw error;
      const facilityById = {};
      (window.__onsenData || []).forEach((f) => { facilityById[f.id] = f; });
      const spots = (rows || [])
        .map((r) => ({ ...r, facility: facilityById[r.facility_id] }))
        .filter((r) => r.facility);

      const prefMap = {}, regionOrderMap = {};
      spots.forEach((s) => {
        const pref = s.prefecture || "", region = s.region || "", city = s.facility.area || s.area || "";
        ((prefMap[pref] ||= {})[region] ||= {})[city] ||= [];
        prefMap[pref][region][city].push(s);
        const key = `${pref}__${region}`, order = Number(s.region_order) || 0;
        if (!(key in regionOrderMap) || order < regionOrderMap[key]) regionOrderMap[key] = order;
      });
      const prefectures = Object.keys(prefMap).sort((x, y) => PREFECTURE_ORDER.indexOf(x) - PREFECTURE_ORDER.indexOf(y));
      const body = prefectures.map((pref) => {
        const regions = Object.keys(prefMap[pref]).sort((x, y) => {
          const d = regionOrderMap[`${pref}__${x}`] - regionOrderMap[`${pref}__${y}`];
          return d !== 0 ? d : x.localeCompare(y, "ja");
        });
        const cityOrder = window.MUNICIPALITIES_BY_PREFECTURE?.[pref] || [];
        const regionsHtml = regions.map((region) => {
          const cityMap = prefMap[pref][region];
          const cities = Object.keys(cityMap).sort((x, y) => {
            const xi = cityOrder.indexOf(x), yi = cityOrder.indexOf(y);
            if (xi === -1 && yi === -1) return x.localeCompare(y, "ja");
            if (xi === -1) return 1;
            if (yi === -1) return -1;
            return xi - yi;
          });
          const citiesHtml = cities.map((city) => `
            <h4 class="onsen-city-heading">📍${escapeHtml(city)}</h4>
            <div class="onsen-area-facility-list">${[...cityMap[city]]
              .sort((x, y) => compareKana(x.facility, y.facility))
              .map((s) => renderAreaFacilityCard(s.facility, "", "温泉詳細", { summary: true }))
              .join("")}</div>`).join("");
          if (!region) return citiesHtml;
          const count = cities.reduce((n, c) => n + cityMap[c].length, 0);
          return `
            <details class="onsen-region-fold" data-label="${escapeHtml(pref)} ${escapeHtml(region)}">
              <summary class="onsen-region-heading">${escapeHtml(region)}<span class="onsen-region-count">${count}件</span></summary>
              <div class="onsen-region-body">${citiesHtml}</div>
            </details>`;
        }).join("");
        return `<section class="onsen-pref-group"><h2 class="onsen-pref-heading">${escapeHtml(pref)}</h2>${regionsHtml}</section>`;
      }).join("") || `<p class="detail-empty">まだ日帰り温泉が登録されていません。</p>`;

      view.innerHTML = `${toolbar}<div class="areas-page-body"><h1><span class="mk-red">♨️ 各地の日帰り温泉まとめ</span></h1><div id="dayTripsContent">${body}</div></div>`;
      $("dayTripsBack")?.addEventListener("click", back);
      const content = $("dayTripsContent");
      content.querySelectorAll("details.onsen-region-fold").forEach((d) => {
        d.addEventListener("toggle", () => {
          if (d.open) d.dataset.openScrollY = String(Math.round(window.scrollY || document.documentElement.scrollTop || 0));
          updateAreaStickyBar();
        });
      });
      content.querySelectorAll(".area-facility-detail-btn").forEach((btn) => {
        btn.addEventListener("click", () => { location.hash = `#detail-${btn.dataset.id}`; });
      });
      updateAreaStickyBar();
    } catch (error) {
      console.error(error);
      view.innerHTML = toolbar + `<div class="detail-empty">読み込みに失敗しました。</div>`;
      $("dayTripsBack")?.addEventListener("click", back);
    }
  }

  const PREFECTURE_ORDER = [
    "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
    "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
    "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県",
    "岐阜県", "静岡県", "愛知県", "三重県",
    "滋賀県", "京都府", "大阪府", "兵庫県", "奈良県", "和歌山県",
    "鳥取県", "島根県", "岡山県", "広島県", "山口県",
    "徳島県", "香川県", "愛媛県", "高知県",
    "福岡県", "佐賀県", "長崎県", "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県"
  ];

  function renderAreasPageContent() {
    const content = $("areasContent");
    if (!content) return;

    const filtered = areasPageData.filter((area) => areaMatchesFilter(area, areasFilterState));

    const statusEl = $("areasFilterStatus");
    const filterActive = areasFilterIsActive(areasFilterState);
    if (statusEl) {
      statusEl.classList.toggle("hidden", !filterActive);
      statusEl.textContent = filterActive ? `🔎 絞り込み中：${filtered.length}件の温泉地を表示中です` : "";
    }

    // 都道府県 → 地方区分 → 市区町村 の階層でグループ化
    const prefMap = {};
    const regionOrderMap = {};
    filtered.forEach((area) => {
      const pref = area.prefecture || "";
      const region = area.region || "";
      const city = area.area || "";
      if (!prefMap[pref]) prefMap[pref] = {};
      if (!prefMap[pref][region]) prefMap[pref][region] = {};
      if (!prefMap[pref][region][city]) prefMap[pref][region][city] = [];
      prefMap[pref][region][city].push(area);

      const regionKey = `${pref}__${region}`;
      const order = Number(area.region_order) || 0;
      if (!(regionKey in regionOrderMap) || order < regionOrderMap[regionKey]) {
        regionOrderMap[regionKey] = order;
      }
    });

    const prefectures = Object.keys(prefMap).sort(
      (a, b) => PREFECTURE_ORDER.indexOf(a) - PREFECTURE_ORDER.indexOf(b)
    );

    content.innerHTML =
      prefectures
        .map((pref) => {
          const regions = Object.keys(prefMap[pref]).sort((a, b) => {
            const orderDiff = regionOrderMap[`${pref}__${a}`] - regionOrderMap[`${pref}__${b}`];
            if (orderDiff !== 0) return orderDiff;
            return a.localeCompare(b, "ja");
          });
          const cityOrder = window.MUNICIPALITIES_BY_PREFECTURE?.[pref] || [];

          const regionsHtml = regions
            .map((region) => {
              const cityMap = prefMap[pref][region];
              const cities = Object.keys(cityMap).sort((a, b) => {
                const ai = cityOrder.indexOf(a);
                const bi = cityOrder.indexOf(b);
                if (ai === -1 && bi === -1) return a.localeCompare(b, "ja");
                if (ai === -1) return 1;
                if (bi === -1) return -1;
                return ai - bi;
              });

              const citiesHtml = cities
                .map((city) => {
                  const areasInCity = [...cityMap[city]].sort(compareKana);
                  return `
                    <h4 class="onsen-city-heading">📍${escapeHtml(city)}</h4>
                    ${areasInCity
                      .map(
                        (area) => `
                          <div class="onsen-area-box">
                            <div class="onsen-area-box-header">
                              <span class="onsen-area-name">♨️ ${escapeHtml(area.name)}</span>
                              <span class="onsen-area-count">${area.facilities.length}件表示</span>
                            </div>
                            ${renderAreaInfoHtml(area)}
                            <button type="button" class="onsen-area-toggle-btn">登録施設一覧はこちら</button>
                            <div class="onsen-area-facility-list hidden">
                              ${area.facilities.map((item) => renderAreaFacilityCard(item, "", "温泉詳細", { summary: true })).join("")}
                            </div>
                          </div>
                        `
                      )
                      .join("")}
                  `;
                })
                .join("");

              if (!region) return citiesHtml;
              const areaCount = cities.reduce((sum, c) => sum + cityMap[c].length, 0);
              // 地域区分ごとに折りたたみ（初期は閉じる。絞り込み中は開いて表示）
              return `
                <details class="onsen-region-fold" data-label="${escapeHtml(pref)} ${escapeHtml(region)}" ${filterActive ? "open" : ""}>
                  <summary class="onsen-region-heading">${escapeHtml(region)}<span class="onsen-region-count">${areaCount}件</span></summary>
                  <div class="onsen-region-body">${citiesHtml}</div>
                </details>
              `;
            })
            .join("");

          return `
            <section class="onsen-pref-group">
              <h2 class="onsen-pref-heading">${escapeHtml(pref)}</h2>
              ${regionsHtml}
            </section>
          `;
        })
        .join("") || `<p class="detail-empty">該当する温泉地がありません。</p>`;

    // 開いた折りたたみの記録（開く前のスクロール位置）
    content.querySelectorAll("details.onsen-region-fold").forEach((d) => {
      d.addEventListener("toggle", () => {
        if (d.open) d.dataset.openScrollY = String(Math.round(window.scrollY || document.documentElement.scrollTop || 0));
        updateAreaStickyBar();
      });
    });
    updateAreaStickyBar();

    content.querySelectorAll(".area-facility-detail-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        location.hash = `#detail-${btn.dataset.id}`;
      });
    });

    content.querySelectorAll(".onsen-area-toggle-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const list = btn.nextElementSibling;
        if (!list) return;
        const isHidden = list.classList.toggle("hidden");
        btn.textContent = isHidden ? "登録施設一覧はこちら" : "閉じる";
      });
    });
  }

  function openAreasFilterModal() {
    const prefectures = [...new Set(areasPageData.map((a) => a.prefecture || "").filter(Boolean))].sort(
      (x, y) => PREFECTURE_ORDER.indexOf(x) - PREFECTURE_ORDER.indexOf(y)
    );

    let modal = $("areasFilterModal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "areasFilterModal";
      modal.className = "hidden";
      modal.setAttribute("aria-hidden", "true");
      document.body.appendChild(modal);
    }

    // 「この条件で絞り込む」を押すまでは反映しない（×で閉じたら破棄）
    let draft = JSON.parse(JSON.stringify(areasFilterState));

    function citiesOf(pref) {
      return [...new Set(areasPageData.filter((a) => (a.prefecture || "") === pref).map((a) => a.area || "").filter(Boolean))].sort(
        (x, y) => {
          const order = window.MUNICIPALITIES_BY_PREFECTURE?.[pref] || [];
          const xi = order.indexOf(x);
          const yi = order.indexOf(y);
          if (xi === -1 && yi === -1) return x.localeCompare(y, "ja");
          if (xi === -1) return 1;
          if (yi === -1) return -1;
          return xi - yi;
        }
      );
    }

    const checkHtml = (key, values) =>
      values
        .map(
          (v) =>
            `<label><input type="checkbox" class="af-check" data-key="${key}" value="${escapeHtml(v)}" ${draft[key].includes(v) ? "checked" : ""}>${escapeHtml(key === "drinkable" ? (AREA_DRINKABLE_LABEL[v] || v) : v)}</label>`
        )
        .join("");

    const fmtTemp = (lo, hi) =>
      `${lo <= AREAS_TEMP_RANGE.min ? `${AREAS_TEMP_RANGE.min}℃以下` : `${lo}℃`} 〜 ${hi >= AREAS_TEMP_RANGE.max ? `${AREAS_TEMP_RANGE.max}℃以上` : `${hi}℃`}`;
    const fmtPh = (lo, hi) =>
      `${lo <= AREAS_PH_RANGE.min + 1e-9 ? `${AREAS_PH_RANGE.min.toFixed(1)}以下` : lo.toFixed(1)} 〜 ${hi >= AREAS_PH_RANGE.max - 1e-9 ? `${AREAS_PH_RANGE.max.toFixed(1)}以上` : hi.toFixed(1)}`;

    const sliderHtml = (id, range, lo, hi, text) => `
      <div class="dual-range" data-range="${id}">
        <div class="dual-range-track"><div class="dual-range-fill"></div></div>
        <input type="range" class="dual-range-input dual-lo" min="${range.min}" max="${range.max}" step="${range.step}" value="${lo}" aria-label="${id === "temp" ? "泉温の下限" : "pH値の下限"}">
        <input type="range" class="dual-range-input dual-hi" min="${range.min}" max="${range.max}" step="${range.step}" value="${hi}" aria-label="${id === "temp" ? "泉温の上限" : "pH値の上限"}">
      </div>
      <p class="dual-range-label" id="areasRangeLabel-${id}">${text}</p>`;

    function renderModalContent() {
      const prevScroll = modal.querySelector(".dialog")?.scrollTop || 0;
      const selectedPrefs = prefectures.filter((p) => draft.prefectures.includes(p));

      const citiesHtml = selectedPrefs.length
        ? selectedPrefs
            .map((p, i) => {
              const cities = citiesOf(p);
              return `<div class="af-city-group af-city-group-${i % 3}"><p class="field-title af-subtitle">${escapeHtml(p)}</p><div class="checks closed-badges">${
                cities.length ? checkHtml("cities", cities) : `<span class="note-inline">登録された市区町村がありません。</span>`
              }</div></div>`;
            })
            .join("")
        : `<p class="note-inline">先に都道府県を選ぶと、選んだ都道府県の市区町村が表示されます。</p>`;

      const indicationsHtml = AREA_INDICATION_GROUPS.map(([title, values]) => {
        const hasChecked = values.some((v) => draft.indications.includes(v));
        return `<details class="af-details" ${hasChecked ? "open" : ""}><summary>${escapeHtml(title)}</summary><div class="checks closed-badges">${checkHtml("indications", values)}</div></details>`;
      }).join("");

      modal.innerHTML = `
        <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="areasFilterModalTitle">
          <button id="areasFilterClose" class="close" type="button" aria-label="閉じる">×</button>
          <div class="modal-head"><span class="modal-icon">🔎</span><div><h2 id="areasFilterModalTitle">温泉地を絞り込む</h2><p>条件を選んで「この条件で絞り込む」を押してください。</p></div></div>

          <p class="field-title">都道府県</p>
          <div class="checks closed-badges">${checkHtml("prefectures", prefectures)}</div>

          <p class="field-title compact-top">市区町村</p>
          ${citiesHtml}

          <p class="field-title compact-top">♨️ 泉質</p>
          <div class="checks closed-badges">${checkHtml("springTypes", AREA_SPRING_TYPES)}</div>

          <p class="field-title compact-top">✨ 適応症・効能</p>
          ${indicationsHtml}

          <p class="field-title compact-top">♨️ 状態・特徴</p>
          <p class="field-title af-subtitle">💧 温泉の色</p><div class="checks closed-badges">${checkHtml("colors", AREA_COLORS)}</div>
          <p class="field-title af-subtitle">😝 温泉の味</p><div class="checks closed-badges">${checkHtml("tastes", AREA_TASTES)}</div>
          <p class="field-title af-subtitle">👃 温泉の匂い</p><div class="checks closed-badges">${checkHtml("smells", AREA_SMELLS)}</div>

          <p class="field-title compact-top">🌡 泉温</p>
          ${sliderHtml("temp", AREAS_TEMP_RANGE, draft.tempLo, draft.tempHi, fmtTemp(draft.tempLo, draft.tempHi))}

          <p class="field-title compact-top">🚰 pH値</p>
          ${sliderHtml("ph", AREAS_PH_RANGE, draft.phLo, draft.phHi, fmtPh(draft.phLo, draft.phHi))}

          <p class="field-title compact-top">🚰 飲用</p>
          <div class="checks closed-badges">${checkHtml("drinkable", AREA_DRINKABLE_OPTIONS)}</div>

          <div class="form-actions">
            <button type="button" id="areasFilterReset" class="secondary">条件をリセット</button>
            <button type="button" id="areasFilterApply" class="primary submit">この条件で絞り込む</button>
          </div>
        </div>
      `;

      const dialog = modal.querySelector(".dialog");
      if (dialog) dialog.scrollTop = prevScroll;

      modal.querySelectorAll(".af-check").forEach((el) => {
        el.addEventListener("change", () => {
          const key = el.dataset.key;
          if (key === "drinkable" && el.checked) {
            // 飲用可／飲用不可は同時に選べない（もう片方は自動で外す）
            modal.querySelectorAll('.af-check[data-key="drinkable"]').forEach((other) => {
              if (other !== el) other.checked = false;
            });
          }
          draft[key] = Array.from(modal.querySelectorAll(`.af-check[data-key="${key}"]:checked`)).map((e) => e.value);
          if (key === "prefectures") {
            // 選ばれていない都道府県の市区町村は外す
            const valid = new Set(draft.prefectures.flatMap((p) => citiesOf(p)));
            draft.cities = draft.cities.filter((c) => valid.has(c));
            renderModalContent();
          }
        });
      });

      // スライダー（2つのつまみ）
      modal.querySelectorAll(".dual-range").forEach((wrap) => {
        const id = wrap.dataset.range;
        const range = id === "temp" ? AREAS_TEMP_RANGE : AREAS_PH_RANGE;
        const loEl = wrap.querySelector(".dual-lo");
        const hiEl = wrap.querySelector(".dual-hi");
        const fill = wrap.querySelector(".dual-range-fill");
        const label = $(`areasRangeLabel-${id}`);
        const round = (v) => (id === "ph" ? Math.round(v * 10) / 10 : Math.round(v));

        function sync(changed) {
          let lo = round(Number(loEl.value));
          let hi = round(Number(hiEl.value));
          if (lo > hi) {
            if (changed === "lo") lo = hi; else hi = lo;
          }
          loEl.value = lo;
          hiEl.value = hi;
          const span = range.max - range.min;
          fill.style.left = `${((lo - range.min) / span) * 100}%`;
          fill.style.width = `${((hi - lo) / span) * 100}%`;
          // つまみが重なった時に、動かせる側が手前に来るようにする
          loEl.style.zIndex = lo > range.min + span / 2 ? 4 : 3;
          hiEl.style.zIndex = lo > range.min + span / 2 ? 3 : 4;
          if (id === "temp") { draft.tempLo = lo; draft.tempHi = hi; label.textContent = fmtTemp(lo, hi); }
          else { draft.phLo = lo; draft.phHi = hi; label.textContent = fmtPh(lo, hi); }
        }
        loEl.addEventListener("input", () => sync("lo"));
        hiEl.addEventListener("input", () => sync("hi"));
        sync("init");
      });

      $("areasFilterClose")?.addEventListener("click", closeAreasFilterModal);
      $("areasFilterReset")?.addEventListener("click", () => {
        draft = emptyAreasFilterState();
        renderModalContent();
      });
      $("areasFilterApply")?.addEventListener("click", () => {
        areasFilterState = JSON.parse(JSON.stringify(draft));
        {
          const st = areasFilterState;
          const summary = {};
          if (st.prefectures.length) summary.prefectures = st.prefectures.slice(0, 10);
          if (st.springTypes.length) summary.springTypes = st.springTypes.slice(0, 10);
          if (st.indications.length) summary.indications = st.indications.slice(0, 10);
          if (st.colors.length || st.tastes.length || st.smells.length) {
            summary.features = [...st.colors, ...st.tastes, ...st.smells].slice(0, 10);
          }
          if (st.drinkable.length) summary.drinkable = st.drinkable;
          if (st.tempLo > AREAS_TEMP_RANGE.min || st.tempHi < AREAS_TEMP_RANGE.max) summary.temperature = [`${st.tempLo}-${st.tempHi}`];
          if (st.phLo > AREAS_PH_RANGE.min + 1e-9 || st.phHi < AREAS_PH_RANGE.max - 1e-9) summary.ph = [`${st.phLo}-${st.phHi}`];
          if (Object.keys(summary).length) trackEvent("filter_apply", { page: "areas", meta: { filters: summary } });
        }
        closeAreasFilterModal();
        renderAreasPageContent();
      });
    }

    renderModalContent();
    modal.classList.remove("hidden");
    modal.setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");
  }

  function closeAreasFilterModal() {
    const modal = $("areasFilterModal");
    if (!modal) return;
    modal.classList.add("hidden");
    modal.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
  }


  function showMyPageList(type) {
    const listView = $("listView");
    const myPageView = $("myPageListView");
    if (!myPageView) return;

    if (mapFullscreenActive) setMapFullscreen(false);

    listView?.classList.add("hidden");
    $("mapSection")?.classList.add("hidden");
    $("siteHeader")?.classList.add("hidden");
    $("heroSection")?.classList.add("hidden");
    $("homeScrollToTopButton")?.classList.add("hidden");
    $("detailView")?.classList.add("hidden");
    $("areasView")?.classList.add("hidden");
    $("dayTripsView")?.classList.add("hidden");
    myPageView.classList.remove("hidden");
    window.scrollTo(0, 0);

    if (!isRealUser(currentUser)) {
      myPageView.innerHTML = `
        <div class="detail-toolbar"><button type="button" id="myPageBack" class="detail-back">← 一覧に戻る</button></div>
        <div class="detail-empty">ログインすると見られます。</div>
      `;
      $("myPageBack")?.addEventListener("click", () => {
        location.hash = "";
      });
      return;
    }

    myPageView.dataset.type = type;

    const facilityById = {};
    (window.__onsenData || []).forEach((f) => {
      facilityById[f.id] = f;
    });

    const matchedFacilities = Object.keys(myFacilityStatusMap)
      .filter((id) => myFacilityStatusMap[id]?.[type])
      .map((id) => facilityById[id])
      .filter(Boolean);

    const title = type === "interested" ? "❤️ ここ気になる一覧" : "✅ 行ったことある一覧";

    myPageView.innerHTML = `
      <div class="detail-toolbar">
        <button type="button" id="myPageBack" class="detail-back">← 一覧に戻る</button>
      </div>
      <div class="areas-page-body">
        <h1>${title}</h1>
        ${
          matchedFacilities.length
            ? `<div class="onsen-area-facility-list">${matchedFacilities
                .map((item) => {
                  const removeLabel = type === "interested" ? "❤️ 気になるを取り消す" : "✅ 行ったことあるを取り消す";
                  const removeBtn = `<button type="button" class="my-page-remove-btn secondary" data-id="${escapeHtml(item.id ?? "")}">${removeLabel}</button>`;
                  return renderAreaFacilityCard(item, removeBtn);
                })
                .join("")}</div>`
            : `<p class="detail-empty">まだ登録されている施設がありません。</p>`
        }
      </div>
    `;

    $("myPageBack")?.addEventListener("click", () => {
      location.hash = "";
    });
    myPageView.querySelectorAll(".area-facility-detail-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        location.hash = `#detail-${btn.dataset.id}`;
      });
    });
    myPageView.querySelectorAll(".my-page-remove-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleFacilityFlag(btn.dataset.id, type);
      });
    });
  }

  function renderMyPageIfActive() {
    const myPageView = $("myPageListView");
    if (!myPageView || myPageView.classList.contains("hidden")) return;
    if (myPageView.dataset.type) showMyPageList(myPageView.dataset.type);
  }

  let listScrollSaved = null;

  function showList() {
    const listView = $("listView");
    const detailView = $("detailView");
    if (!listView || !detailView) return;

    detailView.classList.add("hidden");
    detailView.innerHTML = "";
    $("areasView")?.classList.add("hidden");
    $("dayTripsView")?.classList.add("hidden");
    $("myPageListView")?.classList.add("hidden");
    listView.classList.remove("hidden");
    $("mapSection")?.classList.remove("hidden");
    $("siteHeader")?.classList.remove("hidden");
    $("heroSection")?.classList.remove("hidden");
    if (leafletMap) {
      setTimeout(() => leafletMap.invalidateSize(), 0);
    }
    // 詳細を開く直前のスクロール位置に戻す
    if (listScrollSaved != null) {
      const y = listScrollSaved;
      listScrollSaved = null;
      window.scrollTo(0, y);
      requestAnimationFrame(() => window.scrollTo(0, y));
      setTimeout(() => window.scrollTo(0, y), 120);
    }
  }

  // ---------------------------------------------------------
  // アクセス解析（匿名・自前）
  // ・個人を特定する情報（IPアドレス・氏名・メール等）は送信しません
  // ・ブラウザごとのランダムIDと、見たページ・端末の種類などだけを記録します
  // ・管理者としてログインしたブラウザ／「Do Not Track」設定／ボットは記録しません
  // ---------------------------------------------------------
  const ANALYTICS_NO_TRACK_KEY = "yuno_no_track";
  let analyticsMemoryIds = null;
  let analyticsLastPageView = { key: "", at: 0 };

  function analyticsRandomId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    } catch (_) {}
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function analyticsIds() {
    if (!analyticsMemoryIds) analyticsMemoryIds = { visitor: analyticsRandomId(), session: analyticsRandomId() };
    let visitor = analyticsMemoryIds.visitor;
    let session = analyticsMemoryIds.session;
    try {
      visitor = localStorage.getItem("yuno_vid") || "";
      if (!visitor) {
        visitor = analyticsMemoryIds.visitor;
        localStorage.setItem("yuno_vid", visitor);
      }
    } catch (_) {
      visitor = analyticsMemoryIds.visitor;
    }
    try {
      session = sessionStorage.getItem("yuno_sid") || "";
      if (!session) {
        session = analyticsMemoryIds.session;
        sessionStorage.setItem("yuno_sid", session);
      }
    } catch (_) {
      session = analyticsMemoryIds.session;
    }
    return { visitor, session };
  }

  function analyticsShouldSkip() {
    try {
      if (!supabaseClient) return true;
      if (localStorage.getItem(ANALYTICS_NO_TRACK_KEY) === "1") return true;
    } catch (_) {}
    if (navigator.doNotTrack === "1" || window.doNotTrack === "1") return true;
    if (navigator.webdriver) return true;
    if (/bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit/i.test(navigator.userAgent || "")) return true;
    return false;
  }

  function analyticsClientInfo() {
    const ua = navigator.userAgent || "";
    const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1; // iPadOS
    let device = "desktop";
    if (/iPad|Tablet/i.test(ua) || touchMac || (/Android/i.test(ua) && !/Mobile/i.test(ua))) device = "tablet";
    else if (/iPhone|iPod|Android.*Mobile|Mobile/i.test(ua)) device = "mobile";

    let os = "その他";
    if (/iPhone|iPad|iPod/i.test(ua) || touchMac) os = "iOS";
    else if (/Android/i.test(ua)) os = "Android";
    else if (/Windows/i.test(ua)) os = "Windows";
    else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
    else if (/Linux|CrOS/i.test(ua)) os = "Linux";

    let browser = "その他";
    if (/\bLine\//i.test(ua)) browser = "LINE";
    else if (/Instagram/i.test(ua)) browser = "Instagram";
    else if (/FBAN|FBAV|FB_IAB/i.test(ua)) browser = "Facebook";
    else if (/Twitter/i.test(ua)) browser = "Twitter";
    else if (/EdgA?\/|Edge\//i.test(ua)) browser = "Edge";
    else if (/FxiOS|Firefox/i.test(ua)) browser = "Firefox";
    else if (/CriOS|Chrome/i.test(ua)) browser = "Chrome";
    else if (/Safari/i.test(ua)) browser = "Safari";
    return { device, os, browser };
  }

  // 流入元は、訪問（タブ）ごとに最初の1回だけ送る
  function analyticsFirstVisitInfo() {
    let alreadySent = false;
    try { alreadySent = sessionStorage.getItem("yuno_ref_sent") === "1"; } catch (_) {}
    if (alreadySent) return { referrer_host: null, utm: null };
    try { sessionStorage.setItem("yuno_ref_sent", "1"); } catch (_) {}

    let referrerHost = null;
    try {
      if (document.referrer) {
        const host = new URL(document.referrer).hostname;
        if (host && host !== location.hostname) referrerHost = host.slice(0, 100);
      }
    } catch (_) {}

    let utm = null;
    try {
      const params = new URLSearchParams(location.search);
      const pick = (k) => (params.get(k) || "").slice(0, 50);
      if (pick("utm_source")) utm = { utm_source: pick("utm_source"), utm_medium: pick("utm_medium"), utm_campaign: pick("utm_campaign") };
    } catch (_) {}
    return { referrer_host: referrerHost, utm };
  }

  function trackEvent(type, { page = null, targetId = null, meta = {} } = {}) {
    try {
      if (analyticsShouldSkip()) return;
      const ids = analyticsIds();
      const info = analyticsClientInfo();
      const row = {
        event_type: type,
        visitor_id: ids.visitor,
        session_id: ids.session,
        user_id: currentUser?.id || null,
        page,
        target_id: targetId !== null && targetId !== undefined && targetId !== "" ? String(targetId).slice(0, 64) : null,
        device: info.device,
        os: info.os,
        browser: info.browser,
        referrer_host: null,
        meta: { ...meta }
      };
      if (type === "page_view") {
        const first = analyticsFirstVisitInfo();
        row.referrer_host = first.referrer_host;
        if (first.utm) row.meta = { ...row.meta, ...first.utm };
      }
      // 結果は待たない（失敗してもサイトの動作には影響させない）
      supabaseClient.from("analytics_events").insert([row]).then(() => {}, () => {});
    } catch (_) {}
  }

  function trackPageView(page, targetId) {
    const key = `${page}|${targetId || ""}`;
    const now = Date.now();
    if (analyticsLastPageView.key === key && now - analyticsLastPageView.at < 1500) return;
    analyticsLastPageView = { key, at: now };
    trackEvent("page_view", { page, targetId });
  }

  // 絞り込み条件のうち、実際に選ばれている項目だけを小さくまとめる
  function summarizeFacetFilters(filters) {
    const out = {};
    if (!filters || typeof filters !== "object") return out;
    Object.entries(filters).forEach(([key, v]) => {
      if (Array.isArray(v)) {
        if (v.length) out[key] = v.slice(0, 10).map((x) => String(x).slice(0, 30));
      } else if (v && typeof v === "object") {
        const keys = Object.keys(v).filter((k) => (Array.isArray(v[k]) ? v[k].length > 0 : !!v[k]));
        if (keys.length) out[key] = keys.slice(0, 10).map((x) => String(x).slice(0, 30));
      }
    });
    return out;
  }

  let analyticsSearchTimer = null;
  let analyticsLastSearch = "";
  function trackSearchSoon() {
    clearTimeout(analyticsSearchTimer);
    analyticsSearchTimer = setTimeout(() => {
      const keyword = value("search").trim().toLowerCase().slice(0, 50);
      if (!keyword || keyword === analyticsLastSearch) return;
      analyticsLastSearch = keyword;
      trackEvent("search", { page: "list", meta: { keyword } });
    }, 1500);
  }

  function analyticsCurrentPageKey() {
    const h = location.hash;
    if (/^#detail-/.test(h)) return "detail";
    if (h === "#areas") return "areas";
    if (h === "#mypage-interested") return "mypage_interested";
    if (h === "#mypage-visited") return "mypage_visited";
    return "list";
  }

  // 外部リンク・電話のタップを記録する
  document.addEventListener(
    "click",
    (event) => {
      try {
        const link = event.target.closest && event.target.closest("a[href]");
        if (!link) return;
        const href = link.getAttribute("href") || "";
        let host = "";
        let kind = "other";
        if (/^tel:/i.test(href)) {
          host = "tel";
          kind = "tel";
        } else if (/^https?:\/\//i.test(href)) {
          host = new URL(href, location.href).hostname;
          if (!host || host === location.hostname) return;
          kind = /rakuten|a8\.net|valuecommerce|afl\.|moshimo|accesstrade/i.test(host)
            ? "ad"
            : link.closest("#detailView")
              ? "facility_link"
              : "other";
        } else {
          return;
        }
        const pageKey = analyticsCurrentPageKey();
        const m = location.hash.match(/^#detail-(.+)$/);
        trackEvent("outbound_click", {
          page: pageKey,
          targetId: m ? decodeURIComponent(m[1]) : null,
          meta: { host: host.slice(0, 100), kind }
        });
      } catch (_) {}
    },
    true
  );

  // 24時間営業のときは営業時間の入力欄を隠すが、「休止時間」だけは入力できるように残す
  function setNormalHoursHidden(hidden) {
    const wrap = $("normalHoursWrap");
    if (!wrap) return;
    wrap.classList.remove("hidden");
    Array.from(wrap.children).forEach((child) => {
      if (child.id === "pauseTimeField") return;
      // ダイアログ内の label は表示指定が優先されて「hidden」クラスでは隠れないため、直接 display を切り替える
      child.style.display = hidden ? "none" : "";
    });
  }

  // ---------------------------------------------------------
  // ホイールピッカー（年月日・数字を、スクロールして選ぶ）
  // ---------------------------------------------------------
  const WHEEL_ITEM_H = 44; // CSS（.wheel-item の高さ）と同じ値
  // ドライヤーの時間表示（秒 → 「3分」「1分30秒」「30秒」）
  function dryerSecText(sec) {
    const s = Number(sec) || 0;
    const m = Math.floor(s / 60), r = s % 60;
    return m && r ? `${m}分${r}秒` : m ? `${m}分` : `${r}秒`;
  }
  function renameLockerKeys(list) {
    const M = { "靴箱の鍵と交換方式": "靴箱の鍵と交換式", "コイン式（有料）": "有料コイン式" };
    return Array.isArray(list) ? list.map((v) => M[v] || v) : list;
  }
  function shoeFeeRow(fee, yen) {
    if (fee === "有料") return detailRow("🪙 利用料金", `<span class="fee-val"><span class="usage-chip c-yellow">有料</span>${yen != null && yen !== "" ? `<span class="badge">${escapeHtml(String(yen))}円</span>` : ""}</span>`);
    if (fee === "無料") return detailRow("🪙 利用料金", `<span class="usage-chip c-blue">無料</span>`);
    return detailField("🪙 利用料金", fee);
  }
  function dryerCountText(v) {
    if (v == null || v === "") return "";
    if (/^\d+$/.test(v)) return `${v}個`;
    if (/^\d+以上$/.test(v)) return `${v.replace("以上", "")}個以上`;
    return v;
  }
  function dryerFeeRow(fee, sec, yen) {
    const f = fee === "あり" ? "有料" : fee === "なし" ? "無料" : fee;
    if (f === "有料") {
      const parts = [];
      if (sec != null && sec !== "") parts.push(dryerSecText(sec));
      if (yen != null && yen !== "") parts.push(`${yen}円`);
      return detailRow("ドライヤー使用料金", `<span class="fee-val"><span class="usage-chip c-yellow">有料</span>${parts.length ? `<span class="fee-txt">${escapeHtml(parts.join(" "))}</span>` : ""}</span>`);
    }
    if (f === "無料") return detailRow("ドライヤー使用料金", `<span class="usage-chip c-blue">無料</span>`);
    return detailField("ドライヤー使用料金", f);
  }
  function dryerFeeText(fee, sec, yen) {
    const f = fee === "あり" ? "有料" : fee === "なし" ? "無料" : fee;
    if (f !== "有料") return f;
    const parts = [];
    if (sec != null && sec !== "") parts.push(dryerSecText(sec));
    if (yen != null && yen !== "") parts.push(`${yen}円`);
    return parts.length ? `有料（${parts.join(" ")}）` : "有料";
  }
  const NUMBER_WHEELS = {
    maleSaunaTempMin: { min: 0, max: 150, itemFormat: "{n}℃", format: "{n}℃", title: "サウナ室内の温度（下限）", def: 90 },
    maleSaunaTempMax: { min: 0, max: 150, itemFormat: "{n}℃", format: "{n}℃", title: "サウナ室内の温度（上限）", def: 100 },
    maleSaunaHumidityMin: { min: 0, max: 100, itemFormat: "{n}%", format: "{n}%", title: "サウナ室内の湿度（下限）", def: 10 },
    maleSaunaHumidityMax: { min: 0, max: 100, itemFormat: "{n}%", format: "{n}%", title: "サウナ室内の湿度（上限）", def: 20 },
    maleSaunaCapacityNumber: { min: 1, max: 30, itemFormat: "{n}人", format: "{n}人", title: "サウナ室内の定員", def: 10, labelMap: {30: "30人以上"} },
    maleSaunaStoveCount: { min: 1, max: 10, itemFormat: "{n}台", format: "{n}台", title: "ストーブの台数", def: 1, labelMap: {10: "10台以上"} },
    maleColdBathCount: { min: 1, max: 10, itemFormat: "{n}個", format: "{n}個", title: "水風呂の個数", def: 1, labelMap: {10: "10個以上"} },
    maleColdBathTempMin: { min: 0, max: 40, itemFormat: "{n}℃", format: "{n}℃", title: "水風呂の温度（下限）", def: 16 },
    maleColdBathTempMax: { min: 0, max: 40, itemFormat: "{n}℃", format: "{n}℃", title: "水風呂の温度（上限）", def: 18 },
    maleColdBathCapacity: { min: 1, max: 10, itemFormat: "{n}人", format: "{n}人", title: "水風呂の定員", def: 4, labelMap: {10: "10人以上"} },
    maleToriToiChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "ととのい椅子の数", def: 1, labelMap: {20: "20脚以上"} },
    maleReclineChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "リクライニングチェアの数", def: 1, labelMap: {20: "20脚以上"} },
    maleInfinityChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "インフィニティチェアの数", def: 1, labelMap: {20: "20脚以上"} },
    maleBenchCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "ベンチの数", def: 1, labelMap: {20: "20脚以上"} },
    maleDeckChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "デッキチェアの数", def: 1, labelMap: {20: "20脚以上"} },
    maleSaunaLoylyIntervalMinutes: { min: 0, max: 120, step: 10, itemFormat: "{n}分", format: "{n}分おき", title: "ロウリュの開催間隔（10分刻み）", def: 30 },
    maleColdBathDepth: { min: 10, max: 150, step: 5, itemFormat: "{n}cm", format: "およそ  {n}cm", title: "水風呂の深さ（5cm刻み）", def: 80 },
    femaleSaunaTempMin: { min: 0, max: 150, itemFormat: "{n}℃", format: "{n}℃", title: "サウナ室内の温度（下限）", def: 90 },
    femaleSaunaTempMax: { min: 0, max: 150, itemFormat: "{n}℃", format: "{n}℃", title: "サウナ室内の温度（上限）", def: 100 },
    femaleSaunaHumidityMin: { min: 0, max: 100, itemFormat: "{n}%", format: "{n}%", title: "サウナ室内の湿度（下限）", def: 10 },
    femaleSaunaHumidityMax: { min: 0, max: 100, itemFormat: "{n}%", format: "{n}%", title: "サウナ室内の湿度（上限）", def: 20 },
    femaleSaunaCapacityNumber: { min: 1, max: 30, itemFormat: "{n}人", format: "{n}人", title: "サウナ室内の定員", def: 10, labelMap: {30: "30人以上"} },
    femaleSaunaStoveCount: { min: 1, max: 10, itemFormat: "{n}台", format: "{n}台", title: "ストーブの台数", def: 1, labelMap: {10: "10台以上"} },
    femaleColdBathCount: { min: 1, max: 10, itemFormat: "{n}個", format: "{n}個", title: "水風呂の個数", def: 1, labelMap: {10: "10個以上"} },
    femaleColdBathTempMin: { min: 0, max: 40, itemFormat: "{n}℃", format: "{n}℃", title: "水風呂の温度（下限）", def: 16 },
    femaleColdBathTempMax: { min: 0, max: 40, itemFormat: "{n}℃", format: "{n}℃", title: "水風呂の温度（上限）", def: 18 },
    femaleColdBathCapacity: { min: 1, max: 10, itemFormat: "{n}人", format: "{n}人", title: "水風呂の定員", def: 4, labelMap: {10: "10人以上"} },
    femaleToriToiChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "ととのい椅子の数", def: 1, labelMap: {20: "20脚以上"} },
    femaleReclineChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "リクライニングチェアの数", def: 1, labelMap: {20: "20脚以上"} },
    femaleInfinityChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "インフィニティチェアの数", def: 1, labelMap: {20: "20脚以上"} },
    femaleBenchCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "ベンチの数", def: 1, labelMap: {20: "20脚以上"} },
    femaleDeckChairCount: { min: 1, max: 20, itemFormat: "{n}脚", format: "{n}脚", title: "デッキチェアの数", def: 1, labelMap: {20: "20脚以上"} },
    femaleSaunaLoylyIntervalMinutes: { min: 0, max: 120, step: 10, itemFormat: "{n}分", format: "{n}分おき", title: "ロウリュの開催間隔（10分刻み）", def: 30 },
    femaleColdBathDepth: { min: 10, max: 150, step: 5, itemFormat: "{n}cm", format: "およそ  {n}cm", title: "水風呂の深さ（5cm刻み）", def: 80 },
    maleDryerCount: { min: 1, max: 15, itemFormat: "{n}個", format: "{n}個", title: "ドライヤーの個数", def: 2, labelMap: { 15: "15個以上" } },
    maleDryerFeeSec: { min: 30, max: 1800, step: 30, fmt: dryerSecText, title: "ドライヤーの時間（30秒刻み）", def: 180 },
    femaleDryerCount: { min: 1, max: 15, itemFormat: "{n}個", format: "{n}個", title: "ドライヤーの個数", def: 2, labelMap: { 15: "15個以上" } },
    femaleDryerFeeSec: { min: 30, max: 1800, step: 30, fmt: dryerSecText, title: "ドライヤーの時間（30秒刻み）", def: 180 },
    maleDryerFeeYen: { min: 10, max: 1000, step: 10, fmt: (n) => `${n}円`, title: "ドライヤーの料金（10円刻み）", def: 100 },
    femaleDryerFeeYen: { min: 10, max: 1000, step: 10, fmt: (n) => `${n}円`, title: "ドライヤーの料金（10円刻み）", def: 100 },
    massageChairCount: { min: 1, max: 20, itemFormat: "{n}台", format: "{n}台", title: "マッサージチェアの設置台数", def: 1, labelMap: { 20: "20台以上" } },
    massageChairMinutes: { min: 5, max: 60, step: 5, itemFormat: "{n}分", format: "{n}分", title: "時間（5分刻み）", def: 15, labelMap: { 60: "60分以上" } },
    massageChairPrice: { min: 50, max: 500, step: 50, itemFormat: "{n}円", format: "{n}円", title: "料金（50円刻み）", def: 100, labelMap: { 500: "500円以上" } },
    __feeMinutes: { min: 5, max: 125, step: 5, itemFormat: "{n}分", format: "{n}分", title: "マッサージの時間（5分刻み）", def: 30, free: "分", labelMap: { 125: "125分以上" } },
    __feePrice: { min: 100, max: 20100, step: 100, itemFormat: "{n}円", format: "{n}円", title: "マッサージの料金（100円刻み）", def: 3000, free: "円", labelMap: { 20100: "20100円以上" } },
    __accPeople: { min: 1, max: 10, itemFormat: "{n}人", format: "{n}人", title: "宿泊の人数", def: 2, labelMap: { 10: "10人以上" } },
    __accFee: { min: 100, max: 10000, step: 100, itemFormat: "{n}円", format: "{n}円", title: "宿泊の料金（100円刻み）", def: 5000, labelMap: { 10000: "10000円以上" } },
    wifiFeeMinutes: { min: 5, max: 120, step: 5, itemFormat: "{n}分", format: "{n}分", title: "Wi-Fiの利用時間（5分刻み）", def: 60, labelMap: { 120: "120分以上" } },
    wifiFeePrice: { min: 50, max: 1000, step: 50, itemFormat: "{n}円", format: "{n}円", title: "Wi-Fiの料金（50円刻み）", def: 100, labelMap: { 1000: "1000円以上" } },
    chargingFeeMinutes: { min: 5, max: 120, step: 5, itemFormat: "{n}分", format: "{n}分", title: "充電の利用時間（5分刻み）", def: 60, labelMap: { 120: "120分以上" } },
    chargingFeePrice: { min: 50, max: 1000, step: 50, itemFormat: "{n}円", format: "{n}円", title: "充電の料金（50円刻み）", def: 100, labelMap: { 1000: "1000円以上" } },
    parkingFeeAmount: { min: 10, max: 2000, step: 10, itemFormat: "{n}円", format: "{n}円", title: "駐車料金（10円刻み）", def: 500, labelMap: { 2000: "2000円以上" } },
    parkingFreeHours: { min: 5, max: 120, step: 5, itemFormat: "{n}分", format: "{n}分", title: "無料の時間（5分刻み）", def: 30, fmt: (n) => (n >= 120 ? "120分以上無料" : `${n}分間無料`) },
    pbCount: { min: 1, max: 20, itemFormat: "{n}個", format: "{n}個", title: "貸切風呂の個数", def: 1, labelMap: { 20: "20個以上" } },
    pbDuration: { min: 5, max: 100, step: 5, itemFormat: "{n}分", format: "{n}分", title: "時間（5分刻み）", def: 60 },
    pbCapacity: { min: 1, max: 10, itemFormat: "{n}人", format: "{n}人", title: "家族風呂・貸切風呂の定員", def: 4, labelMap: { 10: "10人以上" } },
    childBoyAgeLimit: { min: 0, max: 18, itemFormat: "{n}歳", format: "{n}歳以下", title: "男児の年齢制限（歳以下）", def: 12 },
    childGirlAgeLimit: { min: 0, max: 18, itemFormat: "{n}歳", format: "{n}歳以下", title: "女児の年齢制限（歳以下）", def: 12 },
    childBoyGradeLimit: { min: 1, max: 6, itemFormat: "{n}年生", format: "小学{n}年生まで", title: "男児（小学〇年生まで）", def: 6 },
    visitVoteHour: { min: 0, max: 23, itemFormat: "{n}時", format: "{n}時台", title: "訪問した時間帯", def: () => new Date().getHours() },
    easyVisitHour: { min: 0, max: 23, itemFormat: "{n}時", format: "{n}時台", title: "訪問した時間帯", def: () => new Date().getHours() },
    childGirlGradeLimit: { min: 1, max: 6, itemFormat: "{n}年生", format: "小学{n}年生まで", title: "女児（小学〇年生まで）", def: 6 }
  };
  // 月日を選ぶ範囲（お盆期間・年末年始）。from/to は [月, 日]。to が from より前の月なら年をまたぐ
  const MD_WHEELS = {
    closedObonStart: { group: "obon", title: "お盆期間の定休日（開始日）", from: [8, 10], to: [8, 20] },
    closedObonEnd: { group: "obon", title: "お盆期間の定休日（終了日）", from: [8, 10], to: [8, 20] },
    closedNewyearStart: { group: "newyear", title: "年末年始の定休日（開始日）", from: [12, 24], to: [1, 15] },
    closedNewyearEnd: { group: "newyear", title: "年末年始の定休日（終了日）", from: [12, 24], to: [1, 15] }
  };
  function mdSequence(cfg) {
    const out = [];
    let [m, d] = cfg.from;
    const [tm, td] = cfg.to;
    for (let guard = 0; guard < 400; guard++) {
      out.push({ m, d });
      if (m === tm && d === td) break;
      const dim = new Date(2023, m, 0).getDate(); // 年はうるう年の影響を受けない2023年で数える
      d += 1;
      if (d > dim) { d = 1; m = m === 12 ? 1 : m + 1; }
    }
    return out;
  }
  const mdText = (v) => { const mt = String(v || "").match(/^(\d+)\/(\d+)$/); return mt ? `${Number(mt[1])}月${Number(mt[2])}日` : ""; };
  function mdIndex(seq, v) { return seq.findIndex((x) => `${x.m}/${x.d}` === v); }
  function openMdWheel(btn) {
    const id = btn.dataset.mdId;
    const cfg = MD_WHEELS[id];
    const input = $(id);
    if (!cfg || !input) return;
    const seq = mdSequence(cfg);
    const isStart = /Start$/.test(id);
    const otherId = id.replace(isStart ? /Start$/ : /End$/, isStart ? "End" : "Start");
    const months = [...new Set(seq.map((x) => x.m))];
    const daysOf = (m) => seq.filter((x) => x.m === m).map((x) => ({ value: x.d, label: `${x.d}日` }));
    let cur = mdIndex(seq, input.value);
    if (cur < 0) cur = isStart ? 0 : seq.length - 1;
    const host = openWheelSheet({ title: cfg.title, showToday: false });
    const mCol = wheelMakeColumn(host, () => rebuildDays());
    const dCol = wheelMakeColumn(host, null);
    function rebuildDays() {
      const list = daysOf(mCol.value());
      if (list.length !== dCol.values.length || list[0].value !== dCol.values[0].value) dCol.resize(list);
    }
    mCol.setValues(months.map((m) => ({ value: m, label: `${m}月` })), months.indexOf(seq[cur].m));
    const dayList = daysOf(seq[cur].m);
    dCol.setValues(dayList, Math.max(0, dayList.findIndex((x) => x.value === seq[cur].d)));
    $("wheelOk").onclick = () => {
      rebuildDays();
      const v = `${mCol.value()}/${dCol.value()}`;
      setWheelInputValue(input, v);
      const other = $(otherId);
      if (other && other.value) {
        const a1 = mdIndex(seq, isStart ? v : other.value), b1 = mdIndex(seq, isStart ? other.value : v);
        if (a1 > b1) setWheelInputValue(other, v); // 開始日が終了日より後（または逆）になったら、反対側を同じ日に合わせる
      }
      refreshWheelFields();
      closeWheel();
    };
    $("wheelClear").onclick = () => { setWheelInputValue(input, ""); refreshWheelFields(); closeWheel(); };
    mCol.col.focus({ preventScroll: true });
  }

  let wheelRoot = null;
  let wheelCloseHandler = null;

  function wheelRange(from, to) {
    const out = [];
    for (let v = from; v <= to; v++) out.push(v);
    return out;
  }

  function ensureWheelRoot() {
    if (wheelRoot) return wheelRoot;
    const root = document.createElement("div");
    root.id = "wheelPicker";
    root.className = "wheel-overlay hidden";
    root.setAttribute("aria-hidden", "true");
    root.innerHTML = `
      <div class="wheel-sheet" role="dialog" aria-modal="true" aria-labelledby="wheelTitle">
        <div class="wheel-head">
          <button type="button" class="wheel-cancel" id="wheelCancel">キャンセル</button>
          <strong id="wheelTitle"></strong>
          <button type="button" class="wheel-ok" id="wheelOk">決定</button>
        </div>
        <div class="wheel-era hidden" id="wheelEra"><button type="button" data-era="seireki">西暦</button><button type="button" data-era="wareki">和暦</button><span id="wheelEraHint"></span></div>
        <div class="wheel-body"><div class="wheel-band"></div><div class="wheel-cols" id="wheelCols"></div></div>
        <div class="wheel-foot">
          <button type="button" class="wheel-clear" id="wheelClear">クリア</button>
          <button type="button" class="wheel-today" id="wheelToday">今日</button>
        </div>
      </div>`;
    document.body.appendChild(root);
    root.addEventListener("click", (e) => { if (e.target === root) closeWheel(); });
    // 背景（ピッカーの列以外）を触ってスライドしても、後ろの画面が動かないようにする
    const blockBackground = (e) => { if (!e.target.closest || !e.target.closest(".wheel-col")) e.preventDefault(); };
    root.addEventListener("touchmove", blockBackground, { passive: false });
    root.addEventListener("wheel", blockBackground, { passive: false });
    $("wheelCancel").addEventListener("click", () => closeWheel());
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !root.classList.contains("hidden")) closeWheel(); });
    wheelRoot = root;
    return root;
  }

  function closeWheel() {
    if (!wheelRoot) return;
    wheelRoot.classList.add("hidden");
    wheelRoot.setAttribute("aria-hidden", "true");
    wheelCloseHandler = null;
    // 他のモーダルが開いていなければ、背景のスクロール固定を解除
    if (!document.querySelector("#modal:not(.hidden), #filterModal:not(.hidden), #feedbackModal:not(.hidden), #areasFilterModal:not(.hidden), #easyRatingModal:not(.hidden)")) {
      document.body.classList.remove("modal-open");
    }
  }

  // 1つの列（スクロールして中央の行を選ぶ）
  // ※ スクロール中の処理を最小限にして、カクつきや固まりを防ぐ
  function wheelMakeColumn(host, onSettle) {
    const col = document.createElement("div");
    col.className = "wheel-col";
    col.tabIndex = 0;
    col.setAttribute("role", "listbox");
    host.appendChild(col);
    const state = { col, values: [], index: 0, timer: null, raf: 0, items: [] };
    const clampIndex = (i) => Math.max(0, Math.min(state.values.length - 1, i));
    const select = (i) => {
      if (i === state.index && state.items[i] && state.items[i].classList.contains("is-selected")) return;
      state.items.forEach((el, k) => {
        if (el.classList.contains("is-selected") && k !== i) { el.classList.remove("is-selected"); el.setAttribute("aria-selected", "false"); }
      });
      state.index = i;
      const el = state.items[i];
      if (el) { el.classList.add("is-selected"); el.setAttribute("aria-selected", "true"); }
    };
    const makeItem = (v, i) => {
      const it = document.createElement("div");
      it.className = "wheel-item";
      it.dataset.index = String(i);
      it.setAttribute("role", "option");
      it.textContent = v.label;
      return it;
    };
    state.scrollTo = (index, smooth) => {
      const i = clampIndex(index);
      select(i);
      col.scrollTo({ top: i * WHEEL_ITEM_H, behavior: smooth ? "smooth" : "auto" });
    };
    state.setValues = (values, index) => {
      state.values = values;
      col.textContent = "";
      const frag = document.createDocumentFragment();
      const pad = () => { const d = document.createElement("div"); d.className = "wheel-pad"; return d; };
      frag.appendChild(pad());
      state.items = values.map((v, i) => { const it = makeItem(v, i); frag.appendChild(it); return it; });
      frag.appendChild(pad());
      col.appendChild(frag);
      state.scrollTo(index, false);
    };
    // 日の列：月が変わって日数だけ変わる時、スクロール位置を保ったまま末尾を増減する（作り直さない）
    state.resize = (values) => {
      const old = state.values.length;
      state.values = values;
      // 既存の項目も新しい表示（日付の数字）に書き換える（12月→1月のように開始日が違う場合に必要）
      for (let i = 0; i < Math.min(old, values.length); i++) {
        if (state.items[i] && state.items[i].textContent !== values[i].label) state.items[i].textContent = values[i].label;
      }
      if (values.length > old) {
        const lastPad = col.lastElementChild;
        for (let i = old; i < values.length; i++) {
          const it = makeItem(values[i], i);
          col.insertBefore(it, lastPad);
          state.items.push(it);
        }
      } else if (values.length < old) {
        for (let i = old - 1; i >= values.length; i--) { state.items[i].remove(); state.items.pop(); }
        if (state.index > values.length - 1) state.scrollTo(values.length - 1, false);
      }
    };
    col.addEventListener("scroll", () => {
      state.lastScroll = Date.now();
      if (state.raf) return;
      state.raf = requestAnimationFrame(() => {
        state.raf = 0;
        const i = clampIndex(Math.round(col.scrollTop / WHEEL_ITEM_H));
        if (i !== state.index) select(i);
      });
      clearTimeout(state.timer);
      state.timer = setTimeout(() => onSettle && onSettle(state.index), 160);
    }, { passive: true });
    col.addEventListener("click", (e) => {
      // 指でスクロールした直後・慣性スクロールを指で止めた時の「タップ」は無視する（選んだ項目へ勝手にジャンプするのを防ぐ）
      if (Date.now() - (state.lastScroll || 0) < 350) return;
      const it = e.target.closest(".wheel-item");
      if (it) state.scrollTo(Number(it.dataset.index), true);
    });
    col.addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp") { e.preventDefault(); state.scrollTo(state.index - 1, true); }
      if (e.key === "ArrowDown") { e.preventDefault(); state.scrollTo(state.index + 1, true); }
    });
    state.value = () => (state.values[state.index] ? state.values[state.index].value : null);
    return state;
  }

  // 西暦 → 和暦ラベル（年の切り替わりの年は「平成31年／令和元年」のように2つ並べる）
  const ERAS = [["令和", 2019], ["平成", 1989], ["昭和", 1926], ["大正", 1912], ["明治", 1868]];
  function eraLabels(y) {
    const out = [];
    for (let i = ERAS.length - 1; i >= 0; i--) {
      const [name, start] = ERAS[i];
      const end = i > 0 ? ERAS[i - 1][1] : 9999;
      if (y >= start && y <= end) {
        // 次の元号が始まる年は、旧元号の表記も並べる
        const n = y - start + 1;
        out.push(`${name}${n === 1 ? "元" : n}年`);
      }
    }
    return out; // 古い元号が先
  }
  function wheelYearItems(yMin, yMax, mode) {
    const list = [];
    for (let y = yMin; y <= yMax; y++) {
      if (mode === "wareki") {
        const labels = eraLabels(y);
        if (!labels.length) list.push({ value: y, label: `${y}年` });
        else labels.forEach((l) => list.push({ value: y, label: l }));
      } else list.push({ value: y, label: `${y}年` });
    }
    return list;
  }
  function wheelEraMode() { try { return localStorage.getItem("wheelEraMode") === "wareki" ? "wareki" : "seireki"; } catch (e) { return "seireki"; } }

  function openWheelSheet({ title, showToday, showEra }) {
    const root = ensureWheelRoot();
    $("wheelEra").classList.toggle("hidden", !showEra);
    $("wheelTitle").textContent = title;
    $("wheelToday").style.display = showToday ? "" : "none";
    $("wheelCols").innerHTML = "";
    root.querySelectorAll(".wheel-free").forEach((x) => x.remove());
    root.classList.remove("hidden");
    root.setAttribute("aria-hidden", "false");
    document.body.classList.add("modal-open");
    return $("wheelCols");
  }

  function setWheelInputValue(el, value) {
    if (!el) return;
    const text = value === null || value === "" ? "" : String(value);
    if (el.tagName === "SELECT" && text && ![...el.options].some((o) => o.value === text)) {
      const opt = document.createElement("option");
      opt.value = text;
      opt.textContent = text;
      el.appendChild(opt);
    }
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function wheelDaysInMonth(y, m) { return new Date(y, m, 0).getDate(); }

  // 年・月・日を1つのピッカーでまとめて選ぶ
  function openDateWheel(field) {
    const prefix = field.dataset.datePrefix;
    const yEl = $(`${prefix}Year`), mEl = $(`${prefix}Month`), dEl = $(`${prefix}Day`);
    if (!yEl || !mEl || !dEl) return;
    const now = new Date();
    const curY = now.getFullYear();
    let year = Number(yEl.value) || curY;
    let month = Number(mEl.value) || now.getMonth() + 1;
    let day = Number(dEl.value) || now.getDate();
    const yMin = Math.min(Number(field.dataset.yearMin) || curY - 20, year);
    const yMax = Math.max(curY + 1, year);
    let eraMode = wheelEraMode();
    let years = wheelYearItems(yMin, yMax, eraMode);
    const months = wheelRange(1, 12).map((v) => ({ value: v, label: `${v}月` }));
    const daysFor = (y, m) => wheelRange(1, wheelDaysInMonth(y, m)).map((v) => ({ value: v, label: `${v}日` }));

    const host = openWheelSheet({ title: field.dataset.dateTitle || "日付を選択", showToday: !["springAnalysis", "legionella"].includes(prefix), showEra: true });
    const yCol = wheelMakeColumn(host, () => { rebuildDays(); updateEraHint(); });
    const eraBox = $("wheelEra");
    function updateEraHint() {
      const y = yCol.value();
      $("wheelEraHint").textContent = y ? (eraMode === "wareki" ? `＝ 西暦${y}年` : (eraLabels(y).slice(-1)[0] ? `＝ ${eraLabels(y).slice(-1)[0]}` : "")) : "";
    }
    function paintEra() {
      eraBox.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.era === eraMode));
    }
    eraBox.onclick = (e) => {
      const b = e.target.closest("button[data-era]");
      if (!b || b.dataset.era === eraMode) return;
      const cur = yCol.value();
      eraMode = b.dataset.era;
      try { localStorage.setItem("wheelEraMode", eraMode); } catch (err) {}
      years = wheelYearItems(yMin, yMax, eraMode);
      let idx = years.findIndex((v) => v.value === cur);
      if (idx < 0) idx = 0;
      yCol.setValues(years, idx);
      paintEra(); updateEraHint();
    };
    const mCol = wheelMakeColumn(host, () => rebuildDays());
    const dCol = wheelMakeColumn(host, null);

    function rebuildDays() {
      const y = yCol.value(), m = mCol.value();
      const list = daysFor(y, m);
      if (list.length !== dCol.values.length) dCol.resize(list);
    }
    yCol.setValues(years, years.findIndex((v) => v.value === year));
    mCol.setValues(months, month - 1);
    dCol.setValues(daysFor(year, month), Math.min(day, wheelDaysInMonth(year, month)) - 1);
    paintEra(); updateEraHint();

    $("wheelOk").onclick = () => {
      rebuildDays();
      setWheelInputValue(yEl, yCol.value());
      setWheelInputValue(mEl, mCol.value());
      setWheelInputValue(dEl, dCol.value());
      refreshWheelFields();
      closeWheel();
    };
    $("wheelClear").onclick = () => {
      [yEl, mEl, dEl].forEach((el) => setWheelInputValue(el, ""));
      refreshWheelFields();
      closeWheel();
    };
    $("wheelToday").onclick = () => {
      const t = new Date();
      const yi = years.findIndex((v) => v.value === t.getFullYear());
      if (yi >= 0) yCol.scrollTo(yi, true);
      mCol.scrollTo(t.getMonth(), true);
      setTimeout(() => { dCol.resize(daysFor(t.getFullYear(), t.getMonth() + 1)); dCol.scrollTo(t.getDate() - 1, true); }, 260);
    };
    yCol.col.focus({ preventScroll: true });
  }

  // 数字を1つ選ぶ（歳以下・小学〇年生まで など）
  function openNumberWheel(btn) {
    const id = btn.dataset.numberId;
    const cfg = NUMBER_WHEELS[id];
    const input = $(id);
    if (!cfg || !input) return;
    const step = cfg.step || 1;
    const values = [];
    for (let n = cfg.min; n <= cfg.max; n += step) values.push({ value: n, label: cfg.fmt ? cfg.fmt(n) : (cfg.labelMap?.[n] ?? cfg.itemFormat.replace("{n}", n)) });
    const cur = input.value !== "" && !Number.isNaN(Number(input.value)) ? Number(input.value) : (typeof cfg.def === "function" ? cfg.def() : cfg.def);
    const host = openWheelSheet({ title: cfg.title, showToday: false });
    const col = wheelMakeColumn(host, null);
    col.setValues(values, Math.max(0, Math.min(values.length - 1, Math.round((cur - cfg.min) / step))));
    let freeInput = null;
    if (cfg.free) {
      const box = document.createElement("div");
      box.className = "wheel-free";
      box.innerHTML = `<span>ホイールにない数値は直接入力</span><input type="number" inputmode="numeric" min="0" step="1" placeholder="数値"><span>${cfg.free}</span>`;
      $("wheelCols").parentElement.insertAdjacentElement("afterend", box);
      freeInput = box.querySelector("input");
      const cv = input.value !== "" ? Number(input.value) : null;
      if (cv !== null && (cv > cfg.max || (cv - cfg.min) % step !== 0)) freeInput.value = String(cv);
    }
    $("wheelOk").onclick = () => {
      const fv = freeInput && freeInput.value.trim() !== "" ? Math.max(0, Math.round(Number(freeInput.value))) : null;
      setWheelInputValue(input, fv !== null && Number.isFinite(fv) ? String(fv) : col.value());
      refreshWheelFields(); closeWheel();
    };
    $("wheelClear").onclick = () => { setWheelInputValue(input, ""); refreshWheelFields(); closeWheel(); };
    if (!freeInput) col.col.focus({ preventScroll: true });
  }

  // 小数（0.1刻み）を、整数部分と小数部分の2つのホイールで選ぶ（泉温・源泉温度・pH値）
  const DECIMAL_WHEELS = {
    springTemperature: { min: 0, max: 150, def: 40, unit: "℃", title: "泉温（0.1℃刻み）" },
    sourceTemperature: { min: 0, max: 150, def: 40, unit: "℃", title: "源泉温度（0.1℃刻み）" },
    springPh: { min: 0, max: 14, def: 7, unit: "", title: "pH値（0.1刻み）" }
  };
  function openDecimalWheel(btn) {
    const id = btn.dataset.decimalId;
    const cfg = DECIMAL_WHEELS[id];
    const input = $(id);
    if (!cfg || !input) return;
    let cur = input.value !== "" && Number.isFinite(Number(input.value)) ? Math.round(Number(input.value) * 10) : cfg.def * 10;
    cur = Math.max(cfg.min * 10, Math.min(cfg.max * 10, cur));
    const ip = Math.floor(cur / 10), dp = cur % 10;
    const decList = (n) => wheelRange(0, n >= cfg.max ? 0 : 9).map((d) => ({ value: d, label: `.${d}${cfg.unit}` }));
    const host = openWheelSheet({ title: cfg.title, showToday: false });
    const iCol = wheelMakeColumn(host, () => rebuild());
    const dCol = wheelMakeColumn(host, null);
    function rebuild() {
      const list = decList(iCol.value());
      if (list.length !== dCol.values.length) dCol.resize(list);
    }
    iCol.setValues(wheelRange(cfg.min, cfg.max).map((v) => ({ value: v, label: String(v) })), ip - cfg.min);
    const dl = decList(ip);
    dCol.setValues(dl, Math.min(dp, dl.length - 1));
    $("wheelOk").onclick = () => {
      rebuild();
      setWheelInputValue(input, String(Math.round((iCol.value() * 10 + dCol.value())) / 10));
      refreshWheelFields();
      closeWheel();
    };
    $("wheelClear").onclick = () => { setWheelInputValue(input, ""); refreshWheelFields(); closeWheel(); };
    iCol.col.focus({ preventScroll: true });
  }

  // ボタンの表示（「2024年5月12日」「小学3年生まで」など）を、入力欄の値に合わせて更新する
  function refreshWheelFields() {
    syncAllExclusive();
    document.querySelectorAll(".date-wheel-field").forEach((field) => {
      const p = field.dataset.datePrefix;
      const y = $(`${p}Year`)?.value, m = $(`${p}Month`)?.value, d = $(`${p}Day`)?.value;
      const text = `${y ? `${y}年` : ""}${m ? `${m}月` : ""}${d ? `${d}日` : ""}`;
      const btn = field.querySelector(".date-wheel-btn");
      if (!btn) return;
      btn.textContent = text || "日付を選択";
      btn.classList.toggle("is-empty", !text);
    });
    document.querySelectorAll(".date-wheel-btn[data-md-id]").forEach((btn) => {
      const v = $(btn.dataset.mdId)?.value;
      const t = mdText(v);
      btn.textContent = t || (/Start$/.test(btn.dataset.mdId) ? "開始日を選択" : "終了日を選択");
      btn.classList.toggle("is-empty", !t);
    });
    document.querySelectorAll(".date-wheel-btn[data-decimal-id]").forEach((btn) => {
      const cfg = DECIMAL_WHEELS[btn.dataset.decimalId];
      const v = $(btn.dataset.decimalId)?.value;
      const has = v !== undefined && v !== "" && Number.isFinite(Number(v));
      btn.textContent = has && cfg ? `${Number(v).toFixed(1)}${cfg.unit}` : "選択してください";
      btn.classList.toggle("is-empty", !has);
    });
    document.querySelectorAll(".date-wheel-btn[data-number-id]").forEach((btn) => {
      const cfg = NUMBER_WHEELS[btn.dataset.numberId];
      const v = $(btn.dataset.numberId)?.value;
      const has = v !== undefined && v !== "";
      btn.textContent = has && cfg ? (cfg.fmt ? cfg.fmt(Number(v)) : (cfg.labelMap?.[Number(v)] ?? cfg.format.replace("{n}", v))) : "選択してください";
      btn.classList.toggle("is-empty", !has);
    });
  }

  document.addEventListener("click", (event) => {
    const btn = event.target.closest?.(".date-wheel-btn");
    if (btn) {
      event.preventDefault();
      const field = btn.closest(".date-wheel-field");
      if (field) openDateWheel(field);
      else if (btn.dataset.numberId) openNumberWheel(btn);
      else if (btn.dataset.decimalId) openDecimalWheel(btn);
      else if (btn.dataset.mdId) openMdWheel(btn);
      return;
    }
    // 「今日／昨日／一昨日」ボタンで値が変わった後に、表示を更新する
    if (event.target.closest?.("[data-quickdate-prefix]")) setTimeout(refreshWheelFields, 0);
  });

  // ---------------------------------------------------------
  // 文字サイズの自動調整（ブラウザの拡大表示を打ち消して、標準の見た目に合わせる）の切り替え
  // ---------------------------------------------------------
  function updateUiScaleToggleLabel() {
    const btn = $("uiScaleToggle");
    if (!btn) return;
    const state = document.documentElement.getAttribute("data-ui-scale");
    btn.textContent = state === "off" ? "🔤 文字サイズの自動調整：オフ（タップでオン）" : "🔤 文字サイズの自動調整：オン（タップでオフ）";
  }
  $("uiScaleToggle")?.addEventListener("click", () => {
    const key = window.__uiScaleKey || "yuno_ui_scale_auto";
    let off = false;
    try { off = localStorage.getItem(key) === "0"; } catch (_) {}
    try { localStorage.setItem(key, off ? "1" : "0"); } catch (_) {}
    window.__applyUiScale?.();
    updateUiScaleToggleLabel();
  });
  new MutationObserver(updateUiScaleToggleLabel).observe(document.documentElement, { attributes: true, attributeFilter: ["data-ui-scale"] });
  updateUiScaleToggleLabel();

  // 「翌」の文字をタップしてもチェックが切り替わる（時間の入力欄はラベルの中にあるため、専用の処理が必要）
  document.addEventListener("click", (event) => {
    const wrap = event.target.closest?.(".next-day-check");
    if (!wrap || event.target.tagName === "INPUT") return;
    event.preventDefault();
    const box = wrap.querySelector("input");
    if (!box) return;
    box.checked = !box.checked;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  });

  function route() {
    // 一覧から別ページへ移る直前に、一覧のスクロール位置を保存する
    const lv = $("listView");
    if (lv && !lv.classList.contains("hidden") && location.hash) {
      listScrollSaved = window.scrollY || document.documentElement.scrollTop || 0;
    }
    const match = location.hash.match(/^#detail-(.+)$/);
    if (match) {
      trackPageView("detail", decodeURIComponent(match[1]));
      showDetail(decodeURIComponent(match[1]));
    } else if (location.hash === "#areas") {
      trackPageView("areas");
      showAreasPage();
    } else if (location.hash === "#daytrips") {
      showDayTripsPage();
    } else if (location.hash === "#mypage-interested") {
      trackPageView("mypage_interested");
      showMyPageList("interested");
    } else if (location.hash === "#mypage-visited") {
      trackPageView("mypage_visited");
      showMyPageList("visited");
    } else {
      trackPageView("list");
      showList();
    }
  }

  // ---------------------------------------------------------
  // 一覧データ取得
  // Supabaseが使える → Supabase
  // 使えない → LocalStorage
  // ---------------------------------------------------------

  function updateMigrateBanner() {
    const banner = $("migrateBanner");
    const text = $("migrateBannerText");
    if (!banner || !text) return;

    const localData = getLocalData();

    if (supabaseClient && localData.length > 0) {
      text.textContent = `この端末にだけ保存されている温泉が${localData.length}件あります。`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }

  async function migrateLocalDataToSupabase() {
    if (!supabaseClient) return;

    const localData = getLocalData();
    if (!localData.length) {
      updateMigrateBanner();
      return;
    }

    const button = $("migrateButton");
    if (button) {
      button.disabled = true;
      button.textContent = "移行しています…";
    }

    let successCount = 0;
    const failed = [];
    const errorMessages = new Set();

    for (const item of localData) {
      const payload = { ...item };
      delete payload.id; // ローカル用の仮IDはSupabase側では使わない

      try {
        await insertSupabaseData(payload);
        successCount += 1;
      } catch (error) {
        console.error("移行失敗:", item.name, error);
        failed.push(item);
        errorMessages.add(error.message || "不明なエラー");
      }
    }

    // 成功した分だけローカルストレージから削除し、失敗した分は端末に残しておく
    saveLocalData(failed);

    if (button) {
      button.disabled = false;
      button.textContent = "Supabaseに移行する";
    }

    if (failed.length) {
      alert(
        `${successCount}件を移行しました。\n` +
        `${failed.length}件は移行できませんでした（この端末には残っています）。\n\n` +
        `エラー内容：\n${[...errorMessages].join("\n")}`
      );
    } else {
      alert(`${successCount}件すべてSupabaseに移行しました。`);
    }

    // 表示をきちんと最新化するため、ページごと読み込み直す
    location.reload();
  }

  // 以前の「夜の露天風呂」設定が端末に残っていても、和モダンに統一する
  try { localStorage.removeItem("yunoHeroTheme"); } catch (e) {}
  document.documentElement.classList.remove("theme-night");


  // 営業時間：「時」を選んだら、「分」が未選択のときは自動で 00 にする（手動で選んだ分はそのまま）
  document.addEventListener("change", (event) => {
    const sel = event.target;
    if (!sel || sel.tagName !== "SELECT") return;
    const box = sel.closest(".time-select");
    if (!box) return;
    const selects = box.querySelectorAll("select");
    if (selects.length < 2 || selects[0] !== sel || sel.value === "") return;
    const minute = selects[1];
    if (minute.value === "" && [...minute.options].some((o) => o.value === "00")) {
      minute.value = "00";
      minute.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });

  // 電話番号：ハイフンがない番号には自動でハイフンを入れる（すでにハイフンがあるものはそのまま）
  const PHONE_AREA3 = new Set("011 015 017 018 019 022 023 024 025 026 027 028 029 042 043 044 045 046 047 048 049 052 053 054 055 058 059 072 073 075 076 077 078 079 082 083 084 086 087 088 089 092 093 095 096 097 098 099".split(" "));
  function formatPhoneNumber(raw) {
    const s = String(raw || "").trim();
    if (!s || /[-‐-‒–—―ー－]/.test(s)) return s; // すでにハイフンあり
    const d = s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[\s()（）]/g, "");
    if (!/^0\d{9,10}$/.test(d)) return s;
    const cut = (...n) => { let p = 0; return n.map((x) => { const t = d.slice(p, p + x); p += x; return t; }).join("-"); };
    if (d.length === 11) return cut(3, 4, 4); // 090・080・070・050 など
    if (/^(0120|0800|0570|0990)/.test(d)) return cut(4, 3, 3);
    if (/^0[36]/.test(d)) return cut(2, 4, 4);
    if (PHONE_AREA3.has(d.slice(0, 3))) return cut(3, 3, 4);
    return cut(4, 2, 4);
  }
  document.addEventListener("focusout", (event) => {
    const el = event.target;
    if (el && el.id === "phone") { const f = formatPhoneNumber(el.value); if (f !== el.value) el.value = f; }
  });

  // 「ただいま ロード中…」の表示（「情報を編集する」を押してから編集画面に切り替わるまで）
  function setPageLoading(on) {
    const el = $("pageLoading");
    if (!el) return;
    el.classList.toggle("hidden", !on);
    el.setAttribute("aria-hidden", on ? "false" : "true");
  }
  setTimeout(() => setPageLoading(false), 20000); // 念のため（通信が止まっても画面を塞がない）
  async function loadAll() {
    await loadAllInner();
  }
  async function loadAllInner() {
    setStatus("温泉一覧を読み込んでいます…");
    updateMigrateBanner();

    try {
      if (supabaseClient) {
        const data = await loadSupabaseData();

        // Supabaseにデータがある場合はそれを表示。
        // 0件ならローカルデータも確認する。
        if (data.length > 0) {
          renderCards(data);
          return;
        }
      }

      const localData = getLocalData();
      renderCards(localData);

      if (supabaseClient) {
        setStatus(
          localData.length
            ? `Supabaseは0件のため、この端末の保存データ${localData.length}件を表示しています。`
            : "Supabaseに温泉がまだ登録されていません。",
          localData.length ? "ok" : ""
        );
      } else {
        setStatus(
          localData.length
            ? `この端末の保存データ${localData.length}件を表示しています。`
            : "Supabase未設定です。まず設定すると、みんなで共有できます。",
          localData.length ? "ok" : ""
        );
      }
    } catch (error) {
      const localData = getLocalData();
      renderCards(localData);

      setStatus(
        localData.length
          ? `Supabaseの読込に失敗したため、この端末の保存データ${localData.length}件を表示しています。`
          : `Supabaseの読込に失敗しました：${error.message || "不明なエラー"}`,
        "error"
      );
    }
  }

  // ---------------------------------------------------------
  // 保存
  // ---------------------------------------------------------

  async function submitModerationRequest(action, targetId, payload, name) {
    if (!supabaseClient) throw new Error("Supabaseが設定されていません。");

    const cleanPayload = payload ? filterKnownColumns(payload) : null;
    if (cleanPayload) delete cleanPayload.id;

    const { error } = await supabaseClient.from("moderation_queue").insert([
      {
        action,
        target_id: targetId || null,
        payload: cleanPayload,
        submitted_name: name || cleanPayload?.name || null,
        status: "pending"
      }
    ]);

    if (error) throw error;
    trackEvent("request_submit", { page: "form", meta: { action } });
  }

  // ---------------------------------------------------------
  // 入力エラーの表示（エラーメッセージと、どこを直せばよいかを案内する）
  // ---------------------------------------------------------
  let currentFormErrors = [];

  function formFieldLabel(el) {
    const ownText = (node) =>
      [...node.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").replace(/\s+/g, " ").trim();
    const label = el.closest("label");
    let text = label ? ownText(label) : "";
    if (!text) text = (el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").trim();
    const legend = el.closest("fieldset")?.querySelector(":scope > legend");
    const legendText = legend ? legend.textContent.replace(/\s+/g, " ").trim() : "";
    if (legendText && text && !legendText.includes(text)) return `${legendText} › ${text}`;
    return text || legendText || el.id || "入力欄";
  }

  function formFieldMessage(el) {
    const v = el.validity;
    if (v.valueMissing) return el.tagName === "SELECT" ? "選択してください" : "入力してください";
    if (v.badInput) return "数値で入力してください";
    if (v.stepMismatch) {
      const step = el.getAttribute("step");
      if (!step || step === "1") return "整数で入力してください";
      const digits = (String(step).split(".")[1] || "").length;
      return digits ? `小数点第${digits}位までの数値で入力してください` : "正しい値を入力してください";
    }
    if (v.rangeUnderflow) return `${el.min}以上の値を入力してください`;
    if (v.rangeOverflow) return `${el.max}以下の値を入力してください`;
    if (v.typeMismatch) return el.type === "url" ? "URLの形式で入力してください" : "正しい形式で入力してください";
    if (v.patternMismatch) return el.title || "正しい形式で入力してください";
    if (v.tooLong) return `${el.maxLength}文字以内で入力してください`;
    return el.validationMessage || "入力内容を確認してください";
  }

  function collectFormErrors() {
    const form = $("form");
    const errors = [];
    if (!form) return errors;

    const common = !!$("genderCommonModeToggle")?.checked;
    const skipTabs = common ? GENDER_COMMON_PAIRS.map((p) => p.femaleTab) : [];

    form.querySelectorAll("input, select, textarea").forEach((el) => {
      if (!el.willValidate || el.closest(".hidden")) return;
      const tabKey = el.closest(".form-section")?.dataset.tab || "";
      if (skipTabs.includes(tabKey)) return; // 男女共通モード中は男性側のエラーだけ案内する

      let message = "";
      if (!el.validity.valid) {
        message = formFieldMessage(el);
      } else if (el.id === "name" && !el.value.trim()) {
        message = "入力してください";
      } else if (el.id === "areaOther" && value("area") === "その他" && !el.value.trim()) {
        message = "入力してください";
      }
      if (!message) return;

      const tabBtn = document.querySelector(`#formTabBar .tab-btn[data-tab-target="${tabKey}"]`);
      errors.push({
        el,
        tabKey,
        tabName: tabBtn ? tabBtn.textContent.replace(/\s+/g, " ").trim() : "",
        label: formFieldLabel(el),
        message
      });
    });
    return errors;
  }

  function renderFormErrors(errors) {
    const box = $("formErrorBox");
    const inline = $("formErrorInline");

    document.querySelectorAll("#form .field-error").forEach((e) => e.classList.remove("field-error"));
    document.querySelectorAll("#form .field-error-wrap").forEach((e) => e.classList.remove("field-error-wrap"));
    document.querySelectorAll("#formTabBar .tab-btn.has-error").forEach((b) => b.classList.remove("has-error"));

    if (!errors.length) {
      if (box) { box.classList.add("hidden"); box.innerHTML = ""; }
      if (inline) { inline.classList.add("hidden"); inline.textContent = ""; }
      return;
    }

    errors.forEach((err) => {
      err.el.classList.add("field-error");
      err.el.closest("label")?.classList.add("field-error-wrap");
      document.querySelector(`#formTabBar .tab-btn[data-tab-target="${err.tabKey}"]`)?.classList.add("has-error");
    });

    if (box) {
      box.innerHTML =
        `<p class="form-error-title">⚠️ 入力内容を確認してください（${errors.length}件）</p>` +
        `<ul>` +
        errors
          .map(
            (err, i) =>
              `<li><button type="button" class="form-error-item" data-error-index="${i}">` +
              (err.tabName ? `<span class="form-error-tab">${escapeHtml(err.tabName)}</span>` : "") +
              `${escapeHtml(err.label)}：<strong>${escapeHtml(err.message)}</strong></button></li>`
          )
          .join("") +
        `</ul><p class="form-error-hint">項目をタップすると、該当の入力欄へ移動します。</p>`;
      box.classList.remove("hidden");
    }
    if (inline) {
      inline.textContent = `⚠️ ${errors.length}件の入力エラーがあります。上のエラー一覧から修正してください。`;
      inline.classList.remove("hidden");
    }
  }

  function goToFormError(err) {
    if (!err || !err.el) return;
    if (err.tabKey) switchFormTab(err.tabKey);
    requestAnimationFrame(() => {
      err.el.scrollIntoView({ block: "center", behavior: "smooth" });
      try { err.el.focus({ preventScroll: true }); } catch (_) {}
    });
  }

  function validateFormUI({ jump = false } = {}) {
    const errors = collectFormErrors();
    currentFormErrors = errors;
    renderFormErrors(errors);
    if (errors.length && jump) goToFormError(errors[0]);
    return errors;
  }

  function clearFormErrors() {
    currentFormErrors = [];
    renderFormErrors([]);
  }

  $("formErrorBox")?.addEventListener("click", (event) => {
    const btn = event.target.closest(".form-error-item");
    if (!btn) return;
    goToFormError(currentFormErrors[Number(btn.dataset.errorIndex)]);
  });

  // エラー表示中は、入力を直すたびに一覧を自動で更新する（直った項目は消える）
  ["input", "change"].forEach((type) => {
    $("form")?.addEventListener(type, () => {
      if (currentFormErrors.length) validateFormUI({ jump: false });
    });
  });

  async function saveOnsen(event) {
    event.preventDefault();

    if ($("genderCommonModeToggle")?.checked) mirrorAllGenderSections();

    // 入力エラーがあれば、メッセージと修正箇所を表示して止める
    if (validateFormUI({ jump: true }).length) return;

    // 写真が選ばれたまま「登録する／更新する」を押した場合：写真は別ボタンで送る仕組みなので、取りこぼさないよう確認する
    const pendingPhoto = photoSelection.length > 0;
    if (pendingPhoto && supabaseClient && currentUser && editingId) {
      const agreed = $("photoAgreeFacility")?.checked && $("photoAgreeOwn")?.checked && $("photoAgreePrivacy")?.checked;
      if (agreed) {
        if (confirm("選んだ写真がまだ投稿されていません。\n施設情報の保存と一緒に、写真も投稿しますか？\n\nOK：写真も投稿する\nキャンセル：写真は投稿せず、保存だけ続ける")) {
          await submitFacilityPhoto();
        }
      } else if (!confirm("写真が選ばれていますが、確認事項の3つのチェックが済んでいないため、写真は投稿されません。\nこのまま施設情報の保存を続けますか？")) {
        return;
      }
    }

    let item;
    try {
      item = collectFormData();
    } catch (error) {
      console.error("フォーム内容の読み取りに失敗:", error);
      alert(
        "フォームの内容を読み取れませんでした。\n\n" +
        `詳細：${error.message || "不明なエラー"}\n\n` +
        "お手数ですが、この画面を閉じてもう一度お試しください。"
      );
      return;
    }

    if (!item.name) {
      alert("温泉名を入力してください。");
      $("name")?.focus();
      return;
    }

    if (!item.prefecture) {
      alert("都道府県を選択してください。");
      $("prefecture")?.focus();
      return;
    }

    if (!value("area")) {
      alert("市区町村・地域を選択してください。");
      $("area")?.focus();
      return;
    }

    if (value("area") === "その他" && !value("areaOther")) {
      alert("市区町村・地域（その他）を入力してください。");
      $("areaOther")?.focus();
      return;
    }

    const isEditing = Boolean(editingId);
    const targetId = editingId;
    const isLocalTarget = isEditing && String(targetId).startsWith("local-");
    const springVotes = collectSpringVotes();

    const saveButton =
      document.querySelector('#form button[type="submit"]') ||
      document.querySelector('#form button:not(#cancel)');

    const originalButtonText = saveButton?.textContent;
    if (saveButton) {
      saveButton.disabled = true;
      saveButton.textContent = "送信中…";
    }

    try {
      if (hasPendingNoteFiles()) {
        if (!supabaseClient || !(await ensureUser())) throw new Error("備考欄への画像添付には、ログインが必要です。ログインしてからもう一度お試しください。");
        item.note_images = await uploadNoteImages();
      }
      if (supabaseClient && !isLocalTarget) {
        await submitModerationRequest(
          isEditing ? "update" : "create",
          isEditing ? targetId : null,
          item,
          item.name
        );

        let visitVoteNote = "";
        if (isEditing) {
          try { await ensureUser(); } catch (_) {}
          await saveSpringVotes(targetId, springVotes);
          visitVoteNote = await submitVisitVoteFromEditForm(targetId);
        }
        setStatus("管理者の確認待ちです。", "ok");
        clearDraft();
        editingId = null;
        resetForm();
        closeModal();

        if (isEditing && location.hash !== `#detail-${targetId}`) {
          location.hash = `#detail-${targetId}`;
        } else if (isEditing) {
          // すでに詳細画面を開いている場合は、投票（色・匂い・交通手段・混雑度）を反映するため再表示する
          try { await showDetail(targetId); } catch (_) {}
        }

        alert(
          (isEditing
            ? `「${item.name}」の更新内容を送信しました。\n\n${visitVoteNote}`
            : `「${item.name}」の登録内容を送信しました。\n\n`) +
          "内容を管理者が確認したあと、サイトに反映されます。しばらくお待ちください。"
        );
      } else {
        // Supabase未設定でも、内容を失わない
        const saved = isEditing
          ? updateLocalData(targetId, item)
          : addLocalData(item);

        clearDraft();
        editingId = null;
        resetForm();
        closeModal();
        await loadAll();

        if (isEditing) {
          await showDetail(targetId);
        }

        alert(
          (isEditing ? "温泉情報を更新しました。\n\n" : "温泉を登録しました。\n\n") +
          "現在はSupabaseのURL・anon keyが未設定なので、" +
          "この端末に保存しています。"
        );
        void saved;
      }
    } catch (error) {
      console.error(error);

      if (!isEditing) {
        // 新規登録時のみ、失敗しても入力内容をローカルへ退避
        try {
          addLocalData(item);
          await loadAll();
        } catch (_) {}
      }

      alert(
        (isEditing ? "更新内容を送信できませんでした。\n\n" : "登録内容を送信できませんでした。\n\n") +
        `詳細：${error.message || "送信に失敗しました。"}` +
        (isEditing ? "" : "\n\n入力内容はこの端末にも保存しました。")
      );

      setStatus(
        isEditing ? "Supabase更新失敗。" : "Supabase保存失敗。端末保存へ切り替えました。",
        "error"
      );
    } finally {
      if (saveButton) {
        saveButton.disabled = false;
        saveButton.textContent = originalButtonText || saveButton.textContent;
      }
    }
  }

  // ---------------------------------------------------------
  // フォーム初期化
  // ---------------------------------------------------------

  function resetForm() {
    const form = $("form");
    if (!form) return;

    form.reset();
    resetUsageToggles();
    clearPhotoPostInputs();
    if ($("photoPostMessage")) $("photoPostMessage").textContent = "";
    setTimeout(refreshPhotoSection, 0);

    if ($("genderCommonModeToggle")) $("genderCommonModeToggle").checked = true;
    setShoeboxMode(false);
    applyGenderCommonModeUI();

    $("duplicateNameSuggestions")?.classList.add("hidden");
    renderMyRatingStars(0);
    setNormalHoursHidden(false);
    populateAreaOptions("", null);

    ["sun", "mon", "tue", "wed", "thu", "fri", "sat", "holiday"].forEach((code) => {
      $(`weekdayHoursWrap_${code}`)?.classList.add("hidden");
    });
    $("closedNthWeekdayWrap")?.classList.add("hidden");
    $("closedMonthlyDatesWrap")?.classList.add("hidden");
    ["closedObonStart", "closedObonEnd", "closedNewyearStart", "closedNewyearEnd"].forEach((id) => { if ($(id)) $(id).value = ""; });
    $("closedObonWrap")?.classList.add("hidden");
    $("closedNewyearWrap")?.classList.add("hidden");
    setTimeout(() => { try { refreshWheelFields(); } catch (e) {} }, 0);

    // 動的なレンタル欄・料金欄は空に戻す
    const maleRentalRows = $("maleRentalRows");
    if (maleRentalRows) {
      maleRentalRows.innerHTML = "";
    }
    const femaleRentalRows = $("femaleRentalRows");
    if (femaleRentalRows) {
      femaleRentalRows.innerHTML = "";
    }
    setRentalMode(false);
    const bathFeeRows = $("bathFeeRows");
    if (bathFeeRows) {
      bathFeeRows.innerHTML = "";
    }
    const otherFeeRows = $("otherFeeRows");
    if (otherFeeRows) {
      otherFeeRows.innerHTML = "";
    }
    resetPrivateBath();
    resetAccommodation();
    resetNoteImages();
    ["pointEarnRows", "memberPerkRows", "pointRewardRows", "bonusPointRows", "ticketFeeRows", "disabilityFeeRows", "privateBathFeeRows", "memberBenefitRows", "specialCouponRows", "restaurantAdditionalHoursRows", "shopAdditionalHoursRows", "massageAdditionalHoursRows", "convenienceStoreHoursRows", "restSpaceHoursRows", "overnightAdditionalHoursRows", "morningBathAdditionalHoursRows", "otherHoursAdditionalHoursRows"].forEach((id) => {
      const el = $(id);
      if (el) el.innerHTML = "";
    });

    // 「その他」の自由記述欄も隠しておく
    $("businessTypeOtherWrap")?.classList.add("hidden");
    $("usageOther")?.classList.add("hidden");
    $("purchaseMethodOther")?.classList.add("hidden");
    $("paymentOther")?.classList.add("hidden");
    $("maleSaunaStoveCountWrap")?.classList.add("hidden");
    $("femaleSaunaStoveCountWrap")?.classList.add("hidden");
    $("maleSaunaStoveCountWrap")?.classList.add("hidden");
    $("femaleSaunaStoveCountWrap")?.classList.add("hidden");
    $("maleBathShapeOther")?.classList.add("hidden");
    $("maleBathMuralTypeOther")?.classList.add("hidden");
    $("maleBathMuralMotifOther")?.classList.add("hidden");
    $("maleBathMuralPlaceOther")?.classList.add("hidden");
    $("femaleBathShapeOther")?.classList.add("hidden");
    $("femaleBathMuralTypeOther")?.classList.add("hidden");
    $("femaleBathMuralMotifOther")?.classList.add("hidden");
    $("femaleBathMuralPlaceOther")?.classList.add("hidden");
    $("maleBathFunctionOther")?.classList.add("hidden");
    $("femaleBathFunctionOther")?.classList.add("hidden");
    $("maleBathLocationOther")?.classList.add("hidden");
    $("femaleBathLocationOther")?.classList.add("hidden");
    $("maleShowerTypeOther")?.classList.add("hidden");
    $("femaleShowerTypeOther")?.classList.add("hidden");
    $("springTypeOther")?.classList.add("hidden");
    $("springColorOther")?.classList.add("hidden");
    $("springSmellOther")?.classList.add("hidden");
    $("springTextureOther")?.classList.add("hidden");
    $("springInfoSourceOther")?.classList.add("hidden");
    $("childInfoSourceOther")?.classList.add("hidden");
    $("maleSaunaFacilityLocationOther")?.classList.add("hidden");
    $("femaleSaunaFacilityLocationOther")?.classList.add("hidden");
    $("maleSaunaTypesOther")?.classList.add("hidden");
    $("femaleSaunaTypesOther")?.classList.add("hidden");
    $("maleSaunaStoveTypeOther")?.classList.add("hidden");
    $("femaleSaunaStoveTypeOther")?.classList.add("hidden");
    $("maleSaunaMatTypeOther")?.classList.add("hidden");
    $("femaleSaunaMatTypeOther")?.classList.add("hidden");
    $("maleSaunaMatPlacementOther")?.classList.add("hidden");
    $("maleSaunaMatUsageOther")?.classList.add("hidden");
    $("femaleSaunaMatPlacementOther")?.classList.add("hidden");
    $("femaleSaunaMatUsageOther")?.classList.add("hidden");
    $("maleSaunaLoylyTypeOther")?.classList.add("hidden");
    $("femaleSaunaLoylyTypeOther")?.classList.add("hidden");
    $("maleSaunaDoorTypeOther")?.classList.add("hidden");
    $("femaleSaunaDoorTypeOther")?.classList.add("hidden");
    $("maleColdBathSourceOther")?.classList.add("hidden");
    $("femaleColdBathSourceOther")?.classList.add("hidden");
    $("maleColdBathCoolingOther")?.classList.add("hidden");
    $("femaleColdBathCoolingOther")?.classList.add("hidden");
    $("maleColdBathFlowOther")?.classList.add("hidden");
    $("femaleColdBathFlowOther")?.classList.add("hidden");
    $("maleOutdoorLocationOther")?.classList.add("hidden");
    $("femaleOutdoorLocationOther")?.classList.add("hidden");
    $("maleIndoorLocationOther")?.classList.add("hidden");
    $("femaleIndoorLocationOther")?.classList.add("hidden");
    $("maleLayingSpaceMaterialOther")?.classList.add("hidden");
    $("femaleLayingSpaceMaterialOther")?.classList.add("hidden");
    $("maleSceneryOther")?.classList.add("hidden");
    $("femaleSceneryOther")?.classList.add("hidden");
    $("maleLockerKeyTypeOther")?.classList.add("hidden");
    $("femaleLockerKeyTypeOther")?.classList.add("hidden");
    $("maleLockerWristbandTypeOther")?.classList.add("hidden");
    $("femaleLockerWristbandTypeOther")?.classList.add("hidden");
    $("maleLockerWristbandUseOther")?.classList.add("hidden");
    $("femaleLockerWristbandUseOther")?.classList.add("hidden");
    $("maleLockerSizeOther")?.classList.add("hidden");
    $("femaleLockerSizeOther")?.classList.add("hidden");
    $("maleShoeboxTypeOther")?.classList.add("hidden");
    $("femaleShoeboxTypeOther")?.classList.add("hidden");
    $("maleShoeboxKeyTypeOther")?.classList.add("hidden");
    $("femaleShoeboxKeyTypeOther")?.classList.add("hidden");
    $("toiletTypesOther")?.classList.add("hidden");
    $("restaurantTypesOther")?.classList.add("hidden");
    $("restaurantPaymentOther")?.classList.add("hidden");
    $("restaurantOtherInfoOther")?.classList.add("hidden");
    $("restaurantHoursWrap")?.classList.add("hidden");
    $("restSpaceTypeOther")?.classList.add("hidden");
    $("restSpaceFeeTypeOtherText")?.classList.add("hidden");
    $("restSpaceFeeAmountWrap")?.classList.add("hidden");
    $("restSpaceHoursWrap")?.classList.add("hidden");
    $("restSpacePerPersonWrap")?.classList.add("hidden");
    $("massageTypesOther")?.classList.add("hidden");
    $("massageHoursWrap")?.classList.add("hidden");
    $("coworkingFeaturesOther")?.classList.add("hidden");
    $("vendingMachineTypesOther")?.classList.add("hidden");
    $("vendingMachineLocationOther")?.classList.add("hidden");
    $("shopItemsOther")?.classList.add("hidden");
    $("shopPaymentOther")?.classList.add("hidden");
    $("parkingFeeAmountWrap")?.classList.add("hidden");
    $("parkingFreeHoursWrap")?.classList.add("hidden");
    $("parkingConditionsOther")?.classList.add("hidden");
    $("parkingTypesOther")?.classList.add("hidden");
    $("parkingAccessibleOther")?.classList.add("hidden");
    $("moneyChangerPlaceOther")?.classList.add("hidden");
    $("userInfoSourceOther")?.classList.add("hidden");
    $("shopHoursWrap")?.classList.add("hidden");
    $("convenienceStoreHoursWrap")?.classList.add("hidden");
    $("wifiFeeWrap")?.classList.add("hidden");
    $("chargingFeeWrap")?.classList.add("hidden");
    const massageFeeRows = $("massageFeeRows");
    if (massageFeeRows) massageFeeRows.innerHTML = "";
    $("maleSaunaHoursWrap")?.classList.add("hidden");
    $("femaleSaunaHoursWrap")?.classList.add("hidden");
    updateConditionalGroups();
    clearFormErrors();
  }

  // ---------------------------------------------------------
  // イベント
  // ---------------------------------------------------------

  function setupEvents() {
    $("form")?.addEventListener("submit", saveOnsen);

    // 施設名の重複チェック（新規追加時のみ）
    let duplicateNameCheckTimer = null;
    $("name")?.addEventListener("input", (event) => {
      clearTimeout(duplicateNameCheckTimer);
      if (editingId) {
        $("duplicateNameSuggestions")?.classList.add("hidden");
        return;
      }
      const query = event.target.value;
      duplicateNameCheckTimer = setTimeout(() => {
        renderDuplicateNameSuggestions(findSimilarNamedOnsens(query));
      }, 400);
    });

    // 入力途中の内容を自動で下書き保存しておく（リロード・誤操作対策）
    // ※項目数が非常に多いフォームのため、保存頻度を抑えて負荷を軽くする
    let draftSaveTimer = null;
    $("form")?.addEventListener("input", () => {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = setTimeout(() => {
        saveDraft(editingId ? "edit" : "add", editingId);
      }, 1500);
    });
    $("form")?.addEventListener("change", () => {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = setTimeout(() => {
        saveDraft(editingId ? "edit" : "add", editingId);
      }, 1500);
    });

    $("search")?.addEventListener("input", () => {
      saveAppState();
      trackSearchSoon();
      // 検索時は現在表示できるデータを再取得
      if (window.__onsenData) {
        renderCards(window.__onsenData);
        updateMap(getFilteredSortedList(window.__onsenData));
      } else {
        renderCards(getLocalData());
        updateMap(getFilteredSortedList(getLocalData()));
      }
    });

    $("sortModeSelect")?.addEventListener("change", () => {
      saveAppState();
      if (window.__onsenData) {
        renderCards(window.__onsenData);
        updateMap(getFilteredSortedList(window.__onsenData));
      } else {
        renderCards(getLocalData());
        updateMap(getFilteredSortedList(getLocalData()));
      }
    });

    $("add")?.addEventListener("click", () => {
      const modal = $("modal");
      if (!modal) return;

      modal.classList.remove("hidden");
      modal.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");

      const draft = getDraft();
      let resumed = false;

      if (draft && draft.mode === "add") {
        const savedAtText = draft.savedAt
          ? new Date(draft.savedAt).toLocaleString("ja-JP")
          : "";
        const ok = confirm(
          `入力途中の内容が残っています（${savedAtText}）。\n続きから編集を再開しますか？\n\n` +
          "「キャンセル」を押すと、この下書きは削除されます。"
        );
        if (ok) {
          resetForm();
          populateForm(draft.data);
          switchFormTab(draft.activeTab || "basic");
          resumed = true;
        } else {
          clearDraft();
        }
      }

      if (!resumed) {
        switchFormTab("basic");

        // レンタル品欄が空なら、まず1行用意しておく（フォーカスは奪わない）
        ["maleRentalRows", "femaleRentalRows"].forEach((containerId) => {
          const rows = $(containerId);
          if (rows && !rows.children.length) {
            addRentalRow(containerId, "", "", { focus: false });
          }
        });

        // 入浴料・その他料金区分も、空ならデフォルトの区分名で行を用意しておく
        const bathFeeRows = $("bathFeeRows");
        if (bathFeeRows && !bathFeeRows.children.length) {
          DEFAULT_BATH_FEE_CATEGORIES.forEach((category) =>
            addFeeRow("bathFeeRows", category, "", { focus: false })
          );
        }

        const otherFeeRows = $("otherFeeRows");
        if (otherFeeRows && !otherFeeRows.children.length) {
          DEFAULT_OTHER_FEE_CATEGORIES.forEach((category) =>
            addFeeRow("otherFeeRows", category, "", { focus: false })
          );
        }

        const massageFeeRows = $("massageFeeRows");
        if (massageFeeRows && !massageFeeRows.children.length) {
          addFeeRow3("massageFeeRows", "", "", "", { focus: false });
        }
      }

      // モーダルを開いたら温泉名欄にフォーカス
      setTimeout(() => $("name")?.focus(), 0);
    });

    $("maleAddRental")?.addEventListener("click", () => addRentalRow("maleRentalRows"));
    $("rentalModeBtn")?.addEventListener("click", () => {
      if (rentalSeparate) {
        if (!rentalSetsEqual() && !confirm("女性側のレンタル品は、男性欄（共通）の内容で置き換わります。共通に戻しますか？")) return;
        // 共通に戻す＝男性欄の内容を共通として使う
        $("femaleRentalRows").innerHTML = "";
        collectRentalItems("maleRentalRows").forEach((entry) => {
          const m = /^(.*)（(\d+)円）$/.exec(entry);
          addRentalRow("femaleRentalRows", m ? m[1] : entry, m ? m[2] : "", { focus: false });
        });
        setRentalMode(false);
      } else {
        // 男女別にする＝いまの共通内容を女性欄にも引き継ぐ
        $("femaleRentalRows").innerHTML = "";
        collectRentalItems("maleRentalRows").forEach((entry) => {
          const m = /^(.*)（(\d+)円）$/.exec(entry);
          addRentalRow("femaleRentalRows", m ? m[1] : entry, m ? m[2] : "", { focus: false });
        });
        setRentalMode(true);
      }
    });
    $("femaleAddRental")?.addEventListener("click", () => addRentalRow("femaleRentalRows"));
    $("addBathFee")?.addEventListener("click", () => addFeeRow("bathFeeRows"));
    $("addRestaurantAdditionalHours")?.addEventListener("click", () =>
      addHoursRangeRow("restaurantAdditionalHoursRows", "", "", { withLastEntry: true, withDays: true, lastLabel: "ラストオーダー" })
    );
    $("restaurantAdditionalHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addOvernightAdditionalHours")?.addEventListener("click", () =>
      addHoursRangeRow("overnightAdditionalHoursRows", "", "", { withLastEntry: true, withDays: true })
    );
    $("overnightAdditionalHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addMorningBathAdditionalHours")?.addEventListener("click", () =>
      addHoursRangeRow("morningBathAdditionalHoursRows", "", "", { withLastEntry: true, withDays: true })
    );
    $("morningBathAdditionalHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addOtherHoursAdditionalHours")?.addEventListener("click", () =>
      addHoursRangeRow("otherHoursAdditionalHoursRows", "", "", { withLastEntry: true, withDays: true })
    );
    $("otherHoursAdditionalHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addShopAdditionalHours")?.addEventListener("click", () => addHoursRangeRow("shopAdditionalHoursRows", "", "", { withLastEntry: true, withDays: true, lastLabel: "ラストオーダー" }));
    $("shopAdditionalHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addRestSpaceHours")?.addEventListener("click", () => addHoursRangeRow("restSpaceHoursRows", "", "", { withDays: true }));
    $("restSpaceHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addConvenienceStoreHours")?.addEventListener("click", () => addHoursRangeRow("convenienceStoreHoursRows", "", "", { withDays: true }));
    $("convenienceStoreHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addMassageAdditionalHours")?.addEventListener("click", () =>
      addHoursRangeRow("massageAdditionalHoursRows", "", "", { withDays: true })
    );
    $("massageAdditionalHoursRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".hours-range-row")?.remove();
    });
    $("addTicketFee")?.addEventListener("click", () => addTicketFeeRow("ticketFeeRows"));
    $("ticketFeeRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".rental-row-3")?.remove();
    });
    $("addPrivateBathFee")?.addEventListener("click", () => {
      addFeeRow("privateBathFeeRows");
      const last = $("privateBathFeeRows")?.querySelector(".rental-row:last-child .fee-category");
      if (last) last.placeholder = "浴場名など（例：檜風呂）";
    });
    $("privateBathFeeRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".rental-row")?.remove();
    });
    setupNoteAttachEvents();
    setupEasyRating();
    setupVisitVoteBox();
    $("addAccRoom")?.addEventListener("click", () => addAccRoom());
    $("accRoomRows")?.addEventListener("click", (event) => {
      const del = event.target.closest(".acc-room-del");
      if (!del) return;
      del.closest(".acc-room")?.remove();
      if (!$("accRoomRows").children.length) addAccRoom();
    });
    $("addPbType")?.addEventListener("click", () => addPbType());
    $("pbTypeRows")?.addEventListener("click", (event) => {
      const del = event.target.closest(".pb-type-del");
      if (!del) return;
      del.closest(".pb-type")?.remove();
      if (!$("pbTypeRows").children.length) addPbType();
      recolorPbTypes();
    });
    document.querySelectorAll('input[name="pbReservation"]').forEach((radio) => {
      radio.addEventListener("change", () => $("pbReservationWrap")?.classList.toggle("hidden", !["要予約", "当日予約可"].includes(radioValue("pbReservation"))));
    });
    document.querySelectorAll('input[name="pbCapacityStatus"]').forEach((radio) => {
      radio.addEventListener("change", () => $("pbCapacityWrap")?.classList.toggle("hidden", radioValue("pbCapacityStatus") !== "人数あり"));
    });
    $("pbShowerTypeOtherCheck")?.addEventListener("change", () => $("pbShowerTypeOther")?.classList.toggle("hidden", !$("pbShowerTypeOtherCheck").checked));
    ["springColor", "springSmell", "springTexture"].forEach((nm) => {
      document.querySelectorAll(`input[name="${nm}"]`).forEach((r) => r.addEventListener("change", () => {
        $(`${nm}Other`)?.classList.toggle("hidden", !$(`${nm}OtherCheck`)?.checked);
      }));
    });
    $("addDisabilityFee")?.addEventListener("click", () => addFeeRow("disabilityFeeRows"));
    $("disabilityFeeRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".rental-row")?.remove();
    });
    $("addPointEarn")?.addEventListener("click", () => addPointEarnRow());
    $("pointEarnRows")?.addEventListener("click", (event) => { event.target.closest(".remove-rental")?.closest(".pt-row")?.remove(); });
    $("pointEarnRows")?.addEventListener("change", (event) => { if (event.target.classList.contains("pe-type")) syncPointEarnRow(event.target.closest(".pt-row")); });
    $("addMemberPerk")?.addEventListener("click", () => addMemberPerkRow());
    $("memberPerkRows")?.addEventListener("click", (event) => { const b = event.target.closest(".remove-rental"); if (b) { b.closest(".perk-row")?.remove(); renumberMemberPerks(); } });
    $("addPointReward")?.addEventListener("click", () => addPointRewardRow());
    $("pointRewardRows")?.addEventListener("click", (event) => { event.target.closest(".remove-rental")?.closest(".pt-row")?.remove(); });
    $("pointRewardRows")?.addEventListener("change", (event) => { if (event.target.classList.contains("pt-type")) { const row = event.target.closest(".pt-row"); row.querySelector(".pt-value").value = ""; syncPointRewardRow(row); } });
    $("addBonusPoint")?.addEventListener("click", () => addBonusPointRow());
    $("bonusPointRows")?.addEventListener("change", (event) => { if (event.target.classList.contains("bp-kind")) syncBonusRow(event.target.closest(".pt-row")); });
    $("bonusPointRows")?.addEventListener("click", (event) => { event.target.closest(".remove-rental")?.closest(".pt-row")?.remove(); });
    document.querySelectorAll('input[name="membershipFeeType"]').forEach((el) => el.addEventListener("change", () => syncMembershipFee(el)));
    document.addEventListener("click", (e) => {
      const yb = e.target.closest && e.target.closest(".benefit-yen");
      if (!yb) return;
      const on = !yb.classList.contains("is-on");
      yb.classList.toggle("is-on", on);
      yb.setAttribute("aria-pressed", on ? "true" : "false");
    });
    $("addMemberBenefit")?.addEventListener("click", () => addBenefitRow("memberBenefitRows"));
    $("memberBenefitRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".rental-row")?.remove();
    });
    $("addSpecialCoupon")?.addEventListener("click", () => addBenefitRow("specialCouponRows"));
    $("specialCouponRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".rental-row")?.remove();
    });
    $("addOtherFee")?.addEventListener("click", () => addFeeRow("otherFeeRows"));

    // 施設業態で「その他」を選んだ時だけ自由記述欄を表示
    $("businessType")?.addEventListener("change", (event) => {
      const wrap = $("businessTypeOtherWrap");
      if (!wrap) return;
      wrap.classList.toggle("hidden", event.target.value !== "その他");
    });

    // 利用条件の「その他」にチェックが入った時だけ自由記述欄を表示
    $("usageOtherCheck")?.addEventListener("change", (event) => {
      const other = $("usageOther");
      if (!other) return;
      other.classList.toggle("hidden", !event.target.checked);
    });

    // 購入方法の「その他」にチェックが入った時だけ自由記述欄を表示
    $("purchaseMethodOtherCheck")?.addEventListener("change", (event) => {
      $("purchaseMethodOther")?.classList.toggle("hidden", !event.target.checked);
    });

    ["springType", "sourceType"].forEach((groupName) => {
      document.querySelectorAll(`input[name="${groupName}"]`).forEach((radio) => {
        radio.addEventListener("change", () => {
          $(`${groupName}Other`)?.classList.toggle("hidden", radioValue(groupName) !== "その他");
        });
      });
    });

    ["male", "female"].forEach((gender) => {
      [
        ["SaunaFacilityLocation", "SaunaFacilityLocationOther"],
        ["SaunaDoorType", "SaunaDoorTypeOther"]
      ].forEach(([groupSuffix, wrapSuffix]) => {
        const groupName = `${gender}${groupSuffix}`;
        const wrapId = `${gender}${wrapSuffix}`;
        document.querySelectorAll(`input[name="${groupName}"]`).forEach((radio) => {
          radio.addEventListener("change", () => {
            const wrap = $(wrapId);
            if (!wrap) return;
            wrap.classList.toggle("hidden", radioValue(groupName) !== "その他");
          });
        });
      });
    });

    // 決済方法の「その他」にチェックが入った時だけ自由記述欄を表示
    $("paymentOtherCheck")?.addEventListener("change", (event) => {
      const other = $("paymentOther");
      if (!other) return;
      other.classList.toggle("hidden", !event.target.checked);
    });

    // 浴場・浴槽関連の「その他」チェックボックスも同様にトグル
    // サウナの利用時間：「利用時間あり」を選んだ時だけ時間欄を表示
    ["male", "female"].forEach((gender) => {
      document.querySelectorAll(`input[name="${gender}SaunaHoursType"]`).forEach((radio) => {
        radio.addEventListener("change", () => {
          const wrap = $(`${gender}SaunaHoursWrap`);
          if (!wrap) return;
          wrap.classList.toggle("hidden", radioValue(`${gender}SaunaHoursType`) !== "利用時間あり");
        });
      });
    });

    // ストーブの台数：「台数を指定」を選んだ時だけ台数欄を表示
    ["male", "female"].forEach((gender) => {
      document.querySelectorAll(`input[name="${gender}SaunaStoveCountStatus"]`).forEach((radio) => {
        radio.addEventListener("change", () => {
          const wrap = $(`${gender}SaunaStoveCountWrap`);
          if (!wrap) return;
          wrap.classList.toggle("hidden", radioValue(`${gender}SaunaStoveCountStatus`) !== "台数あり");
        });
      });
    });

    // お食事処・休憩スペース等施設：条件付き表示のトグル一覧
    [
      ["restaurantHoursType", "営業時間あり", "restaurantHoursWrap"],
      ["restSpaceHoursType", "営業時間あり", "restSpaceHoursWrap"],
      ["restSpacePerPersonType", "時間指定", "restSpacePerPersonWrap"],
      ["massageHoursType", "営業時間あり", "massageHoursWrap"],
      ["shopHoursType", "利用時間あり", "shopHoursWrap"],
      ["convenienceStoreHoursType", "営業時間あり", "convenienceStoreHoursWrap"],
      ["wifiFacility", "有料", "wifiFeeWrap"],
      ["chargingSpot", "有料", "chargingFeeWrap"]
    ].forEach(([name, triggerValue, wrapId]) => {
      document.querySelectorAll(`input[name="${name}"]`).forEach((radio) => {
        radio.addEventListener("change", () => {
          const wrap = $(wrapId);
          if (!wrap) return;
          wrap.classList.toggle("hidden", radioValue(name) !== triggerValue);
        });
      });
    });

    // 休憩スペースの利用料金：「その他」を選んだ時だけ自由記述欄を表示
    document.querySelectorAll('input[name="restSpaceFeeType"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const other = $("restSpaceFeeTypeOtherText");
        const feeWrap = $("restSpaceFeeAmountWrap");
        if (other) other.classList.toggle("hidden", radioValue("restSpaceFeeType") !== "その他");
        if (feeWrap) feeWrap.classList.toggle("hidden", radioValue("restSpaceFeeType") !== "別料金");
      });
    });

    $("addMassageFee")?.addEventListener("click", () => addFeeRow3("massageFeeRows"));
    $("massageFeeRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;
      button.closest(".rental-row")?.remove();
    });

    // 駐車料金：「有料」を選んだ時だけ料金欄を表示
    document.querySelectorAll('input[name="parkingFeeType"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        const wrap = $("parkingFeeAmountWrap");
        if (!wrap) return;
        wrap.classList.toggle("hidden", radioValue("parkingFeeType") !== "有料");
      });
    });

    // 最終訪問日・最終情報確認日：今日／昨日／一昨日ボタン
    document.querySelectorAll("[data-quickdate-prefix]").forEach((button) => {
      button.addEventListener("click", () => {
        const prefix = button.dataset.quickdatePrefix;
        const offset = Number(button.dataset.quickdateOffset || 0);
        const d = new Date();
        d.setDate(d.getDate() + offset);
        if ($(`${prefix}Year`)) $(`${prefix}Year`).value = String(d.getFullYear());
        if ($(`${prefix}Month`)) $(`${prefix}Month`).value = String(d.getMonth() + 1);
        if ($(`${prefix}Day`)) $(`${prefix}Day`).value = String(d.getDate());
      });
    });

    [
      ["maleBathShapeOtherCheck", "maleBathShapeOther"],
      ["femaleBathShapeOtherCheck", "femaleBathShapeOther"],
      ["maleBathFunctionOtherCheck", "maleBathFunctionOther"],
      ["femaleBathFunctionOtherCheck", "femaleBathFunctionOther"],
      ["maleBathLocationOtherCheck", "maleBathLocationOther"],
      ["femaleBathLocationOtherCheck", "femaleBathLocationOther"],
      ["maleShowerTypeOtherCheck", "maleShowerTypeOther"],
      ["femaleShowerTypeOtherCheck", "femaleShowerTypeOther"],
      ["springTypeOtherCheck", "springTypeOther"],
      ["springColorOtherCheck", "springColorOther"],
      ["springSmellOtherCheck", "springSmellOther"],
      ["springTextureOtherCheck", "springTextureOther"],
      ["springInfoSourceOtherCheck", "springInfoSourceOther"],
      ["childInfoSourceOtherCheck", "childInfoSourceOther"],
      ["maleSaunaTypesOtherCheck", "maleSaunaTypesOther"],
      ["femaleSaunaTypesOtherCheck", "femaleSaunaTypesOther"],
      ["maleSaunaMatTypeOtherCheck", "maleSaunaMatTypeOther"],
      ["maleBathMuralTypeOtherCheck", "maleBathMuralTypeOther"],
      ["maleBathMuralMotifOtherCheck", "maleBathMuralMotifOther"],
      ["maleBathMuralPlaceOtherCheck", "maleBathMuralPlaceOther"],
      ["femaleSaunaMatTypeOtherCheck", "femaleSaunaMatTypeOther"],
      ["femaleBathMuralTypeOtherCheck", "femaleBathMuralTypeOther"],
      ["femaleBathMuralMotifOtherCheck", "femaleBathMuralMotifOther"],
      ["femaleBathMuralPlaceOtherCheck", "femaleBathMuralPlaceOther"],
      ["maleSaunaMatPlacementOtherCheck", "maleSaunaMatPlacementOther"],
      ["maleSaunaMatUsageOtherCheck", "maleSaunaMatUsageOther"],
      ["femaleSaunaMatPlacementOtherCheck", "femaleSaunaMatPlacementOther"],
      ["femaleSaunaMatUsageOtherCheck", "femaleSaunaMatUsageOther"],
      ["maleSaunaLoylyTypeOtherCheck", "maleSaunaLoylyTypeOther"],
      ["femaleSaunaLoylyTypeOtherCheck", "femaleSaunaLoylyTypeOther"],
      ["maleColdBathSourceOtherCheck", "maleColdBathSourceOther"],
      ["femaleColdBathSourceOtherCheck", "femaleColdBathSourceOther"],
      ["maleColdBathCoolingOtherCheck", "maleColdBathCoolingOther"],
      ["femaleColdBathCoolingOtherCheck", "femaleColdBathCoolingOther"],
      ["maleColdBathFlowOtherCheck", "maleColdBathFlowOther"],
      ["femaleColdBathFlowOtherCheck", "femaleColdBathFlowOther"],
      ["maleOutdoorLocationOtherCheck", "maleOutdoorLocationOther"],
      ["femaleOutdoorLocationOtherCheck", "femaleOutdoorLocationOther"],
      ["maleIndoorLocationOtherCheck", "maleIndoorLocationOther"],
      ["femaleIndoorLocationOtherCheck", "femaleIndoorLocationOther"],
      ["maleLayingSpaceMaterialOtherCheck", "maleLayingSpaceMaterialOther"],
      ["femaleLayingSpaceMaterialOtherCheck", "femaleLayingSpaceMaterialOther"],
      ["maleSceneryOtherCheck", "maleSceneryOther"],
      ["femaleSceneryOtherCheck", "femaleSceneryOther"],
      ["maleLockerKeyTypeOtherCheck", "maleLockerKeyTypeOther"],
      ["femaleLockerKeyTypeOtherCheck", "femaleLockerKeyTypeOther"],
      ["maleLockerWristbandTypeOtherCheck", "maleLockerWristbandTypeOther"],
      ["femaleLockerWristbandTypeOtherCheck", "femaleLockerWristbandTypeOther"],
      ["maleLockerWristbandUseOtherCheck", "maleLockerWristbandUseOther"],
      ["femaleLockerWristbandUseOtherCheck", "femaleLockerWristbandUseOther"],
      ["maleLockerSizeOtherCheck", "maleLockerSizeOther"],
      ["femaleLockerSizeOtherCheck", "femaleLockerSizeOther"],
      ["maleShoeboxTypeOtherCheck", "maleShoeboxTypeOther"],
      ["femaleShoeboxTypeOtherCheck", "femaleShoeboxTypeOther"],
      ["maleShoeboxKeyTypeOtherCheck", "maleShoeboxKeyTypeOther"],
      ["femaleShoeboxKeyTypeOtherCheck", "femaleShoeboxKeyTypeOther"],
      ["toiletTypesOtherCheck", "toiletTypesOther"],
      ["restaurantTypesOtherCheck", "restaurantTypesOther"],
      ["restaurantPaymentOtherCheck", "restaurantPaymentOther"],
      ["restaurantOtherInfoOtherCheck", "restaurantOtherInfoOther"],
      ["restSpaceTypeOtherCheck", "restSpaceTypeOther"],
      ["massageTypesOtherCheck", "massageTypesOther"],
      ["coworkingFeaturesOtherCheck", "coworkingFeaturesOther"],
      ["vendingMachineTypesOtherCheck", "vendingMachineTypesOther"],
      ["vendingMachineLocationOtherCheck", "vendingMachineLocationOther"],
      ["shopItemsOtherCheck", "shopItemsOther"],
      ["shopPaymentOtherCheck", "shopPaymentOther"],
      ["parkingConditionsOtherCheck", "parkingConditionsOther"],
      ["parkingTypesOtherCheck", "parkingTypesOther"],
      ["parkingAccessibleOtherCheck", "parkingAccessibleOther"],
      ["moneyChangerPlaceOtherCheck", "moneyChangerPlaceOther"],
      ["userInfoSourceOtherCheck", "userInfoSourceOther"]
    ].forEach(([checkId, inputId]) => {
      $(checkId)?.addEventListener("change", (event) => {
        const other = $(inputId);
        if (!other) return;
        other.classList.toggle("hidden", !event.target.checked);
      });
    });

    // 浴場の場所は単一選択：「その他」を選んだ時だけ入力欄を表示
    ["male", "female"].forEach((g) => {
      document.querySelectorAll(`input[name="${g}BathLocation"]`).forEach((r) => {
        r.addEventListener("change", () => $(`${g}BathLocationOther`)?.classList.toggle("hidden", radioValue(`${g}BathLocation`) !== "その他"));
      });
    });

    $("maleRentalRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;

      button.closest(".rental-row")?.remove();
    });

    $("femaleRentalRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;

      button.closest(".rental-row")?.remove();
    });

    $("bathFeeRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;

      button.closest(".rental-row")?.remove();
    });

    $("otherFeeRows")?.addEventListener("click", (event) => {
      const button = event.target.closest(".remove-rental");
      if (!button) return;

      button.closest(".rental-row")?.remove();
    });

    document.querySelectorAll("#formTabBar .tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchFormTab(btn.dataset.tabTarget));
    });

    $("migrateButton")?.addEventListener("click", () => migrateLocalDataToSupabase());

    // ---------------------------------------------------------
    // ログイン・アカウント機能
    // ---------------------------------------------------------

    $("openAuthButton")?.addEventListener("click", openAuthModal);
    $("userInfoLoginPrompt")?.addEventListener("click", openAuthModal);
    $("authClose")?.addEventListener("click", closeAuthModal);
    $("authCancel")?.addEventListener("click", closeAuthModal);

    $("authToggleMode")?.addEventListener("click", () => {
      setAuthMode(authMode === "login" ? "signup" : "login");
    });

    $("authSubmit")?.addEventListener("click", async () => {
      const email = value("authEmail").trim();
      const password = value("authPassword");
      const errorEl = $("authError");
      errorEl?.classList.add("hidden");

      if (!email || !password) {
        if (errorEl) {
          errorEl.textContent = "メールアドレスとパスワードを入力してください。";
          errorEl.classList.remove("hidden");
        }
        return;
      }

      try {
        if (authMode === "signup") {
          const { error } = await supabaseClient.auth.signUp({ email, password });
          if (error) throw error;
          alert("登録できました。確認メールが届いていればご確認ください。");
        } else {
          const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
          if (error) throw error;
        }
        await refreshAuthState();
        closeAuthModal();
      } catch (error) {
        if (errorEl) {
          errorEl.textContent = error.message || "処理できませんでした。";
          errorEl.classList.remove("hidden");
        }
      }
    });

    $("authGoogleButton")?.addEventListener("click", async () => {
      try {
        const { error } = await supabaseClient.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: location.href.split("#")[0] }
        });
        if (error) throw error;
      } catch (error) {
        alert(`Googleログインを開始できませんでした：${error.message || "不明なエラー"}`);
      }
    });

    $("authLogoutButton")?.addEventListener("click", async () => {
      await supabaseClient.auth.signOut();
      await refreshAuthState();
      closeAuthModal();
    });

    $("authSaveProfile")?.addEventListener("click", async () => {
      try {
        const { error } = await supabaseClient.auth.updateUser({
          data: { display_name: value("authDisplayName").trim() }
        });
        if (error) throw error;
        await refreshAuthState();
        alert("保存しました。");
      } catch (error) {
        alert(`保存できませんでした：${error.message || "不明なエラー"}`);
      }
    });

    $("goToInterestedList")?.addEventListener("click", () => {
      closeAuthModal();
      location.hash = "#mypage-interested";
    });
    $("goToVisitedList")?.addEventListener("click", () => {
      closeAuthModal();
      location.hash = "#mypage-visited";
    });

    if (supabaseClient) refreshAuthState();

    // ---------------------------------------------------------
    // ⭐️ 自分の評価（星レーティング）
    // ---------------------------------------------------------

    document.querySelectorAll("#myRatingStars .rating-star").forEach((star) => {
      star.addEventListener("click", async () => {
        const targetOnsenId = editingId;
        if (!targetOnsenId) {
          alert("この施設を登録したあとに評価できます。");
          return;
        }
        if (!(await ensureUser())) {
          openAuthModal();
          return;
        }
        submitMyRating(targetOnsenId, Number(star.dataset.star));
      });
    });

    initTriToggles();
    ["photoAgreeFacility", "photoAgreeOwn", "photoAgreePrivacy"].forEach((id) => $(id)?.addEventListener("change", updatePhotoSubmitState));
    $("photoFile")?.addEventListener("change", () => {
      addPhotoFiles($("photoFile").files);
      $("photoFile").value = ""; // 同じ写真をもう一度選べるように、選択欄は空に戻す
    });
    $("photoPreviewList")?.addEventListener("click", (e) => {
      const rm = e.target.closest("[data-photo-remove]");
      if (!rm) return;
      const i = Number(rm.dataset.photoRemove);
      const [removed] = photoSelection.splice(i, 1);
      if (removed) URL.revokeObjectURL(removed.url);
      if ($("photoPostMessage")) $("photoPostMessage").textContent = "";
      renderPhotoPreviews();
    });
    $("photoSubmitButton")?.addEventListener("click", submitFacilityPhoto);
    $("myPhotoList")?.addEventListener("click", async (e) => {
      const del = e.target.closest("[data-photo-del]");
      if (!del || !supabaseClient || !currentUser) return;
      if (!confirm("この写真を削除しますか？")) return;
      const wrap = del.closest(".my-photo");
      const path = wrap?.dataset.path;
      const { error } = await supabaseClient.from("onsen_photos").delete().eq("id", del.dataset.photoDel).eq("user_id", currentUser.id);
      if (error) { alert(`削除できませんでした：${error.message}`); return; }
      if (path) await supabaseClient.storage.from(PHOTO_BUCKET).remove([path]);
      loadMyFacilityPhotos();
    });

    $("saveMyImpressionButton")?.addEventListener("click", () => {
      submitMyImpression(editingId, value("myImpression").trim());
    });

    if (supabaseClient) loadRatingSummary();
    if (supabaseClient) loadOnsenAreasForMap();

    // 絞り込み検索モーダル
    // ご意見・アイデアフォーム
    $("name")?.addEventListener("input", updateEditingBar);
    $("is24Hours")?.addEventListener("change", (event) => {
      setNormalHoursHidden(event.target.checked);
    });

    const dialogEl = document.querySelector("#modal .dialog");
    dialogEl?.addEventListener("scroll", () => {
      $("scrollToTopButton")?.classList.toggle("hidden", dialogEl.scrollTop < 400);
      updateEditingBar();
    });
    $("scrollToTopButton")?.addEventListener("click", () => {
      dialogEl?.scrollTo({ top: 0, behavior: "smooth" });
    });

    $("prefecture")?.addEventListener("change", (event) => {
      populateAreaOptions(event.target.value, null);
    });
    $("area")?.addEventListener("change", (event) => {
      $("areaOtherWrap")?.classList.toggle("hidden", event.target.value !== "その他");
    });

    $("openFeedbackButton")?.addEventListener("click", () => {
      $("feedbackModal")?.classList.remove("hidden");
      $("feedbackModal")?.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");
    });
    function closeFeedbackModal() {
      $("feedbackModal")?.classList.add("hidden");
      $("feedbackModal")?.setAttribute("aria-hidden", "true");
      document.body.classList.remove("modal-open");
      if ($("feedbackMessage")) $("feedbackMessage").value = "";
    }
    $("feedbackClose")?.addEventListener("click", closeFeedbackModal);
    $("feedbackCancel")?.addEventListener("click", closeFeedbackModal);
    let feedbackModalPressStartedOnBackdrop = false;
    $("feedbackModal")?.addEventListener("pointerdown", (event) => {
      feedbackModalPressStartedOnBackdrop = event.target === $("feedbackModal");
    });
    $("feedbackModal")?.addEventListener("click", (event) => {
      if (event.target === $("feedbackModal") && feedbackModalPressStartedOnBackdrop) {
        closeFeedbackModal();
      }
      feedbackModalPressStartedOnBackdrop = false;
    });
    $("feedbackSubmit")?.addEventListener("click", async () => {
      const message = value("feedbackMessage").trim();
      if (!message) {
        alert("内容を入力してください。");
        return;
      }
      if (!supabaseClient) {
        alert("現在この機能は利用できません（Supabase未設定）。");
        return;
      }
      const btn = $("feedbackSubmit");
      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "送信中…";
      try {
        const { error } = await supabaseClient.from("feedback").insert([{ message }]);
        if (error) throw error;
        closeFeedbackModal();
        alert("ご意見を送信しました。ありがとうございます！");
      } catch (error) {
        alert(`送信できませんでした。\n\n詳細：${error.message || "不明なエラー"}`);
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    });

    $("openDayTripsButton")?.addEventListener("click", () => {
      location.hash = "#daytrips";
    });
    $("openAreasButton")?.addEventListener("click", () => {
      location.hash = "#areas";
    });

    $("openFilterButton")?.addEventListener("click", () => {
      $("filterModal")?.classList.remove("hidden");
      $("filterModal")?.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");
    });

    function closeFilterModal() {
      $("filterModal")?.classList.add("hidden");
      $("filterModal")?.setAttribute("aria-hidden", "true");
      document.body.classList.remove("modal-open");
    }

    $("filterClose")?.addEventListener("click", closeFilterModal);

    let filterModalPressStartedOnBackdrop = false;
    $("filterModal")?.addEventListener("pointerdown", (event) => {
      filterModalPressStartedOnBackdrop = event.target === $("filterModal");
    });
    $("filterModal")?.addEventListener("click", (event) => {
      if (event.target === $("filterModal") && filterModalPressStartedOnBackdrop) {
        closeFilterModal();
      }
      filterModalPressStartedOnBackdrop = false;
    });

    // 都道府県を選ぶと、その都道府県の市区町村チェックボックスを表示
    document.querySelectorAll(".filter-prefecture").forEach((el) => {
      el.addEventListener("change", buildCityFilterGroups);
    });

    // 施設分類「すべて」の一括チェック
    $("filterCategoryAll")?.addEventListener("change", (event) => {
      document.querySelectorAll(".filter-category").forEach((el) => {
        el.checked = event.target.checked;
      });
    });
    document.querySelectorAll(".filter-category").forEach((el) => {
      el.addEventListener("change", () => {
        const all = document.querySelectorAll(".filter-category");
        const checked = document.querySelectorAll(".filter-category:checked");
        if ($("filterCategoryAll")) {
          $("filterCategoryAll").checked = all.length === checked.length;
        }
      });
    });

    // 駐車場検索「すべて」の一括チェック
    $("filterParkingAll")?.addEventListener("change", (event) => {
      document.querySelectorAll(".filter-parking").forEach((el) => {
        el.checked = event.target.checked;
      });
    });
    document.querySelectorAll(".filter-parking").forEach((el) => {
      el.addEventListener("change", () => {
        const all = document.querySelectorAll(".filter-parking");
        const checked = document.querySelectorAll(".filter-parking:checked");
        if ($("filterParkingAll")) {
          $("filterParkingAll").checked = all.length === checked.length;
        }
      });
    });

    // 料金プリセットを選ぶとスライダーにも反映
    document.querySelectorAll('input[name="filterPrice"]').forEach((el) => {
      el.addEventListener("change", () => {
        filterPriceSliderTouched = false;
        const val = el.value;
        const num = Number(val.replace(/[^0-9]/g, ""));
        if ($("filterPriceSlider") && !Number.isNaN(num) && num > 0) {
          $("filterPriceSlider").value = Math.min(num, 2000);
          $("filterPriceSliderValue").textContent = Math.min(num, 2000).toLocaleString();
        } else if ($("filterPriceSlider")) {
          $("filterPriceSlider").value = 2000;
          $("filterPriceSliderValue").textContent = "2,000";
        }
      });
    });

    // スライダーを直接動かした場合は、そちらを優先する
    $("filterPriceSlider")?.addEventListener("input", (event) => {
      filterPriceSliderTouched = true;
      document.querySelectorAll('input[name="filterPrice"]').forEach((el) => {
        el.checked = false;
      });
      $("filterPriceSliderValue").textContent = Number(event.target.value).toLocaleString();
    });

    // サウナ検索：2つのつまみのスライダー
    document.querySelectorAll('.dual-range[data-range="fsauna"], .dual-range[data-range="fcold"]').forEach((wrap) => {
      const isSauna = wrap.dataset.range === "fsauna";
      const range = isSauna ? FILTER_SAUNA_RANGE : FILTER_COLD_RANGE;
      const loEl = wrap.querySelector(".dual-lo"), hiEl = wrap.querySelector(".dual-hi"), fill = wrap.querySelector(".dual-range-fill");
      const label = $(isSauna ? "filterSaunaLabel" : "filterColdLabel");
      function sync(changed) {
        let lo = Number(loEl.value), hi = Number(hiEl.value);
        if (lo > hi) { if (changed === "lo") lo = hi; else hi = lo; }
        loEl.value = lo; hiEl.value = hi;
        const span = range.max - range.min;
        fill.style.left = `${((lo - range.min) / span) * 100}%`;
        fill.style.width = `${((hi - lo) / span) * 100}%`;
        loEl.style.zIndex = lo > range.min + span / 2 ? 4 : 3;
        hiEl.style.zIndex = lo > range.min + span / 2 ? 3 : 4;
        label.textContent = lo <= range.min && hi >= range.max ? "指定しない"
          : `${lo <= range.min ? `${range.min}℃以下` : `${lo}℃`} 〜 ${hi >= range.max ? `${range.max}℃以上` : `${hi}℃`}`;
      }
      loEl.addEventListener("input", () => sync("lo"));
      hiEl.addEventListener("input", () => sync("hi"));
      wrap.addEventListener("filtersync", () => sync("init"));
      sync("init");
    });

    $("filterReset")?.addEventListener("click", () => {
      resetFilterForm();
      filterPriceSliderTouched = false;
      window.__activeFacetFilters = null;
      saveAppState();
      renderCardsWithData(window.__onsenData);
    });

    $("filterApply")?.addEventListener("click", () => {
      window.__activeFacetFilters = collectFacetFilters();
      {
        const summary = summarizeFacetFilters(window.__activeFacetFilters);
        if (Object.keys(summary).length) trackEvent("filter_apply", { page: "list", meta: { filters: summary } });
      }
      saveAppState();
      closeFilterModal();
      renderCardsWithData(window.__onsenData);
    });

    ["sun", "mon", "tue", "wed", "thu", "fri", "sat", "holiday"].forEach((code) => {
      $(`weekdayHoursEnabled_${code}`)?.addEventListener("change", (event) => {
        $(`weekdayHoursWrap_${code}`)?.classList.toggle("hidden", !event.target.checked);
      });
    });

    $("closedNthWeekdayEnabled")?.addEventListener("change", (event) => {
      $("closedNthWeekdayWrap")?.classList.toggle("hidden", !event.target.checked);
    });
    $("closedMonthlyDatesEnabled")?.addEventListener("change", (event) => {
      $("closedMonthlyDatesWrap")?.classList.toggle("hidden", !event.target.checked);
    });
    [["closedObonStatus", "closedObonWrap"], ["closedNewyearStatus", "closedNewyearWrap"]].forEach(([name, wrapId]) => {
      document.querySelectorAll(`input[name="${name}"]`).forEach((el) => {
        el.addEventListener("change", () => {
          $(wrapId)?.classList.toggle("hidden", radioValue(name) !== "あり");
        });
      });
    });

    window.addEventListener("scroll", () => {
      $("homeScrollToTopButton")?.classList.toggle("hidden", window.scrollY < 400);
    });
    $("homeScrollToTopButton")?.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    $("showMoreButton")?.addEventListener("click", () => {
      listDisplayLimit += LIST_PAGE_SIZE;
      renderCards(lastRenderCardsList || window.__onsenData || []);
    });

    $("mapStyleToggleButton")?.addEventListener("click", () => {
      const order = window.ONSEN_PROTOMAPS_CONFIG?.apiKey ? ["osm", "aerial", "dark"] : ["osm", "aerial"];
      const currentIndex = order.indexOf(currentMapStyle);
      const nextStyle = order[(currentIndex + 1) % order.length] || "osm";
      applyMapStyle(nextStyle);
    });

    $("showCurrentLocationButton")?.addEventListener("click", () => {
      highlightedFacilityId = null;
      requestUserLocation({ recenter: true });
    });

    $("mapExpandButton")?.addEventListener("click", () => {
      setMapFullscreen(!mapFullscreenActive);
    });

    $("mapLegendToggle")?.addEventListener("click", () => {
      const legend = $("mapLegend");
      if (!legend) return;
      const nowHidden = legend.classList.toggle("hidden");
      $("mapLegendToggle").textContent = nowHidden ? "🏷 凡例を表示" : "🏷 凡例を閉じる";
      // 凡例の表示・非表示で地図の高さが変わるため、地図の描画サイズも更新する
      setTimeout(() => {
        leafletMap?.invalidateSize();
        resizeMapLibreCanvas();
      }, 0);
    });

    $("extractLatLngButton")?.addEventListener("click", () => {
      const url = value("googleMapsUrl");

      if (!url) {
        alert("先にGoogleマップのリンクを入力してください。");
        return;
      }

      const coords = extractLatLngFromGoogleMapsUrl(url);

      if (!coords) {
        alert(
          "このリンクからは緯度経度を読み取れませんでした。\n\n" +
          "短縮リンク（maps.app.goo.gl等）の場合は、一度ブラウザでリンクを開いて、" +
          "展開された長いURLを貼り直してから、もう一度お試しください。"
        );
        return;
      }

      setValue("lat", coords.lat);
      setValue("lng", coords.lng);
      alert(`緯度・経度を入力しました。\n緯度：${coords.lat}\n経度：${coords.lng}`);
    });

    // クリップボードからリンクを読み取る（iPhoneはコピー形式によって readText が空になることがあるため、複数の方法を順に試す）
    async function readClipboardLink() {
      let text = "";
      // iPhoneは読み取りのたびに「ペースト」の吹き出しが出るため、拒否・無視された時は2回目を試さない
      try { text = ((await navigator.clipboard.readText()) || "").trim(); } catch (_) { return ""; }
      if (text) return text;
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          for (const type of ["text/plain", "text/uri-list", "text/html"]) {
            if (!item.types.includes(type)) continue;
            let t = await (await item.getType(type)).text();
            if (type === "text/html") t = (t.match(/https?:\/\/[^\s"'<>]+/) || [""])[0];
            t = (t || "").trim();
            if (t) return t;
          }
        }
      } catch (_) {}
      return "";
    }
    function applyPastedMapsLink(text) {
      const m = String(text).match(/https?:\/\/[^\s"'<>]+/); // 文章つきでコピーされた場合も、リンク部分だけ取り出す
      setValue("googleMapsUrl", m ? m[0] : String(text).trim());
      $("googleMapsUrl")?.dispatchEvent(new Event("input", { bubbles: true }));
      $("googleMapsUrl")?.blur(); // 貼り付け後はキーボード（文字入力モード）を閉じる
      $("extractLatLngButton")?.click(); // 貼り付けと同時に緯度経度も取得する
    }
    $("pasteGoogleMapsUrlButton")?.addEventListener("click", async () => {
      // 方法1：入力欄への「貼り付け」として実行する（長押しペーストと同じ経路。成功すると下の paste イベントが緯度経度まで取得する）
      const input = $("googleMapsUrl");
      let pasted = false;
      if (input) {
        input.setAttribute("inputmode", "none"); // 貼り付け中にキーボードが一瞬出ないようにする
        input.focus({ preventScroll: true });
        const before = input.value;
        try { document.execCommand("paste"); } catch (_) {}
        await new Promise((r) => setTimeout(r, 400));
        pasted = input.value !== before;
        input.blur();
        input.removeAttribute("inputmode");
      }
      if (pasted) return;
      // 方法2：クリップボードAPIで読み取る
      const text = await readClipboardLink();
      if (text) { applyPastedMapsLink(text); return; }
      // 読み取れなかった：アラートは出さず（出すと「ペースト」の吹き出しが消えるため）、画面内の案内だけ表示する
      const hint = $("pasteGoogleMapsUrlHint");
      if (hint) hint.classList.remove("hidden");
    });
    // 入力欄に直接ペーストした時も、緯度経度を自動取得する
    $("googleMapsUrl")?.addEventListener("paste", (event) => {
      const t = (event.clipboardData?.getData("text") || "").trim();
      if (!t) return;
      event.preventDefault();
      applyPastedMapsLink(t);
    });

    $("clearGoogleMapsUrlButton")?.addEventListener("click", () => {
      if (!value("googleMapsUrl")) {
        alert("削除するリンクが入力されていません。");
        return;
      }
      setValue("googleMapsUrl", "");
    });

    $("close")?.addEventListener("click", closeModal);
    $("cancel")?.addEventListener("click", closeModal);

    // 背景（バックドロップ）を押し始めて、そのまま押し終えた時だけ閉じる。
    // ダイアログ内をスクロールした際に指が背景側で離れて誤って閉じてしまう
    // モバイルでの不具合を防ぐため、押し始めた場所も背景かどうかを確認する。
    let modalPressStartedOnBackdrop = false;

    $("modal")?.addEventListener("pointerdown", (event) => {
      modalPressStartedOnBackdrop = event.target === $("modal");
    });

    $("modal")?.addEventListener("click", (event) => {
      if (event.target === $("modal") && modalPressStartedOnBackdrop) {
        closeModal();
      }
      modalPressStartedOnBackdrop = false;
    });

    // カードクリック・Enterキーで詳細画面へ
    $("cards")?.addEventListener("click", (event) => {
      if (event.target.closest("a")) return; // 外部リンクはそのまま開く
      if (event.target.closest(".show-on-map")) return; // マップ確認ボタンは別処理
      if (event.target.closest("#clearHighlightButton")) return; // 解除ボタンは別処理
      if (event.target.closest(".toggle-interested")) return; // 気になるボタンは別処理
      if (event.target.closest(".toggle-visited")) return; // 行った済みボタンは別処理

      const card = event.target.closest(".card");
      if (!card) return;

      const id = card.getAttribute("data-id");
      if (id) location.hash = `detail-${encodeURIComponent(id)}`;
    });

    $("cards")?.addEventListener("click", (event) => {
      const button = event.target.closest(".show-on-map");
      if (!button) return;
      showFacilityOnMap(button.dataset.id);
    });

    $("cards")?.addEventListener("click", (event) => {
      if (!event.target.closest("#clearHighlightButton")) return;
      highlightedFacilityId = null;
      renderCardsWithData(window.__onsenData || getLocalData());
    });

    $("cards")?.addEventListener("click", (event) => {
      const button = event.target.closest(".toggle-interested");
      if (!button) return;
      toggleFacilityFlag(button.dataset.id, "interested");
    });

    $("cards")?.addEventListener("click", (event) => {
      const button = event.target.closest(".toggle-visited");
      if (!button) return;
      toggleFacilityFlag(button.dataset.id, "visited");
    });

    $("cards")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;

      const card = event.target.closest(".card");
      if (!card) return;

      event.preventDefault();
      const id = card.getAttribute("data-id");
      if (id) location.hash = `detail-${encodeURIComponent(id)}`;
    });

    window.addEventListener("hashchange", route);
  }

  function switchFormTab(tabKey) {
    document.querySelectorAll('.form-section[data-tab]').forEach((section) => {
      section.classList.toggle("tab-active", section.dataset.tab === tabKey);
    });
    document.querySelectorAll("#formTabBar .tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tabTarget === tabKey);
    });
    const dialog = document.querySelector(".dialog");
    if (dialog) dialog.scrollTop = 0;
  }

  // ---------------------------------------------------------
  // 浴場情報・サウナ関連・シャワー/アメニティ・ロッカー/靴箱の
  // 男女共通入力モード（男性側の入力内容を女性側にも自動反映する）
  // ---------------------------------------------------------

  const GENDER_COMMON_PAIRS = [
    { pair: "facility", maleTab: "facility-male", femaleTab: "facility-female" },
    { pair: "sauna", maleTab: "sauna-male", femaleTab: "sauna-female" },
    { pair: "amenity", maleTab: "amenity-male", femaleTab: "amenity-female" },
    { pair: "locker", maleTab: "locker-male", femaleTab: "locker-female" }
  ];

  function getGenderSectionFields(tabKey) {
    const section = document.querySelector(`.form-section[data-tab="${tabKey}"]`);
    if (!section) return [];
    return Array.from(section.querySelectorAll("input, textarea, select"));
  }

  // 男性側の入力内容を、同じ並び順の女性側フィールドにそのままコピーする
  function mirrorGenderSection(maleTab, femaleTab) {
    const maleFields = getGenderSectionFields(maleTab);
    const femaleFields = getGenderSectionFields(femaleTab);
    maleFields.forEach((mEl, i) => {
      const fEl = femaleFields[i];
      if (!fEl) return;
      if (mEl.type === "checkbox" || mEl.type === "radio") {
        if (fEl.checked !== mEl.checked) {
          fEl.checked = mEl.checked;
        }
      } else if (fEl.value !== mEl.value) {
        fEl.value = mEl.value;
      }
    });
    updateConditionalGroups();
  }

  // ---- 靴箱：基本は男女共通。ボタンで男女別に切り替え ----
  let shoeboxSeparate = false;
  function shoeboxFields(g) {
    const s = $(`${g}ShoeboxSection`);
    return s ? Array.from(s.querySelectorAll("input, textarea, select")) : [];
  }
  function mirrorShoebox() {
    const m = shoeboxFields("male"), f = shoeboxFields("female");
    m.forEach((mEl, i) => {
      const fEl = f[i];
      if (!fEl) return;
      if (mEl.type === "checkbox" || mEl.type === "radio") { fEl.checked = mEl.checked; }
      else if (fEl.value !== mEl.value) { fEl.value = mEl.value; }
    });
    updateConditionalGroups();
  }
  function shoeboxFieldsEqual() {
    const m = shoeboxFields("male"), f = shoeboxFields("female");
    if (m.length !== f.length) return false;
    return m.every((mEl, i) => (mEl.type === "checkbox" || mEl.type === "radio") ? mEl.checked === f[i].checked : mEl.value === f[i].value);
  }
  function setShoeboxMode(separate) {
    shoeboxSeparate = !!separate;
    $("femaleShoeboxSection")?.classList.toggle("shoebox-off", !shoeboxSeparate);
    const head = $("maleShoeboxHeading");
    if (head) head.textContent = shoeboxSeparate ? "🚹 男性 靴箱" : "👟 靴箱（男女共通）";
    const btn = $("shoeboxModeBtn");
    if (btn) btn.textContent = shoeboxSeparate ? "🔗 男女共通に戻す" : "🔀 男女別に入力する";
    if (!shoeboxSeparate) mirrorShoebox();
  }
  $("shoeboxModeBtn")?.addEventListener("click", () => {
    if (shoeboxSeparate) {
      if (!shoeboxFieldsEqual() && !confirm("女性側の靴箱の入力内容は、男性側の内容で置き換わります。共通に戻しますか？")) return;
      setShoeboxMode(false);
    } else {
      setShoeboxMode(true);
    }
  });
  ["input", "change"].forEach((ev) => $("maleShoeboxSection")?.addEventListener(ev, () => { if (!shoeboxSeparate) mirrorShoebox(); }));

  function mirrorAllGenderSections() {
    GENDER_COMMON_PAIRS.forEach(({ maleTab, femaleTab }) => mirrorGenderSection(maleTab, femaleTab));
  }

  // 編集時：男女の入力内容がすべて一致していれば共通モード、
  // 1つでも異なっていれば既存データを壊さないよう男女別モードにする
  function sectionsAreEqual(maleTab, femaleTab) {
    const maleFields = getGenderSectionFields(maleTab);
    const femaleFields = getGenderSectionFields(femaleTab);
    if (maleFields.length !== femaleFields.length) return false;
    return maleFields.every((mEl, i) => {
      const fEl = femaleFields[i];
      if (!fEl) return false;
      if (mEl.type === "checkbox" || mEl.type === "radio") return mEl.checked === fEl.checked;
      return mEl.value === fEl.value;
    });
  }

  function detectGenderCommonModeFromData() {
    return GENDER_COMMON_PAIRS.every(({ maleTab, femaleTab }) => sectionsAreEqual(maleTab, femaleTab));
  }

  function applyGenderCommonModeUI() {
    const isCommon = !!$("genderCommonModeToggle")?.checked;
    let needTabSwitch = false;

    document.querySelectorAll("#formTabBar .tab-btn[data-gender-common-pair]").forEach((btn) => {
      const commonLabel = btn.dataset.genderCommonLabel;
      if (commonLabel) btn.textContent = isCommon ? commonLabel : btn.dataset.originalLabel || btn.textContent;
    });

    document.querySelectorAll("#formTabBar .tab-btn[data-gender-common-hide]").forEach((btn) => {
      btn.classList.toggle("hidden", isCommon);
      if (isCommon && btn.classList.contains("active")) needTabSwitch = true;
    });

    if (isCommon) mirrorAllGenderSections();

    if (needTabSwitch) {
      const hiddenTarget = document.querySelector("#formTabBar .tab-btn.active[data-gender-common-hide]");
      const pairKey = hiddenTarget?.dataset.genderCommonHide;
      const maleBtn = pairKey
        ? document.querySelector(`#formTabBar .tab-btn[data-gender-common-pair="${pairKey}"]`)
        : null;
      switchFormTab(maleBtn?.dataset.tabTarget || "basic");
    }
  }

  // 元のラベル（🚹 男性 ○○）を保持しておき、共通モードOFFで戻せるようにする
  document.querySelectorAll("#formTabBar .tab-btn[data-gender-common-pair]").forEach((btn) => {
    btn.dataset.originalLabel = btn.textContent;
  });

  $("genderCommonModeToggle")?.addEventListener("change", applyGenderCommonModeUI);

  GENDER_COMMON_PAIRS.forEach(({ maleTab, femaleTab }) => {
    const section = document.querySelector(`.form-section[data-tab="${maleTab}"]`);
    section?.addEventListener("input", () => {
      if ($("genderCommonModeToggle")?.checked) mirrorGenderSection(maleTab, femaleTab);
    });
    section?.addEventListener("change", () => {
      if ($("genderCommonModeToggle")?.checked) mirrorGenderSection(maleTab, femaleTab);
    });
  });

  // 編集画面：スクロールしたら上部に「現在 〇〇 編集中…」を固定表示
  function updateEditingBar() {
    const dlg = document.querySelector("#modal .dialog");
    const bar = $("editingBar");
    const text = $("editingBarText");
    if (!dlg || !bar || !text) return;
    const show = dlg.scrollTop > 120;
    bar.classList.toggle("show", show);
    if (!show) return;
    // ダイアログの余白に合わせて、画面の端いっぱいに広げる
    const cs = getComputedStyle(dlg);
    const wrap = bar.parentElement;
    if (wrap) wrap.style.top = `-${cs.paddingTop}`;
    bar.style.left = `-${cs.paddingLeft}`;
    bar.style.right = `-${cs.paddingRight}`;
    const name = (($("name") && $("name").value) || "").trim() || "新しい施設";
    const label = `現在　${name}　編集中…✍🏻️`;
    if (text.textContent !== label) text.textContent = label;
    bar.dataset.len = String(name.length > 18 ? 3 : name.length > 12 ? 2 : 1);
  }

  function closeModal() {
    const modal = $("modal");
    if (!modal) return;

    modal.classList.add("hidden");
    modal.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
    document.querySelector("#modal .dialog")?.scrollTo(0, 0);
    $("scrollToTopButton")?.classList.add("hidden");
    $("editingBar")?.classList.remove("show");

    // 編集状態やフォームの内容が残らないよう、閉じるたびに初期状態へ戻す
    editingId = null;
    resetForm();
    const titleEl = $("modalTitle");
    if (titleEl) titleEl.textContent = "施設を追加";
    const submitButton = document.querySelector('#form button[type="submit"]');
    if (submitButton) submitButton.textContent = "登録する";
  }

  // renderCardsをデータ保持にも対応させる
  // ---------------------------------------------------------
  // 地図（Leaflet / OpenStreetMap）
  // ---------------------------------------------------------

  let leafletMap = null;
  let leafletMarkerGroup = null;
  let currentTileLayer = null;
  let currentMapStyle = "osm";

  const TILE_LAYER_CONFIGS = {
    aerial: {
      url: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
      options: {
        maxZoom: 18,
        attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル（航空写真）</a>'
      }
    },
    osm: {
      url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      options: {
        maxZoom: 18,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
      }
    }
  };

  // 道路番号バッジ（roads_shieldsレイヤー）を国道のみに絞り込む（見た目は既定のバッジのまま）
  function customizeRoadShields(mlMap) {
    if (!mlMap || !mlMap.getLayer || !mlMap.getLayer("roads_shields")) return;

    mlMap.setFilter("roads_shields", [
      "all",
      ["in", ["get", "kind"], ["literal", ["highway", "major_road"]]],
      ["has", "shield_text"],
      ["<=", ["length", ["get", "shield_text"]], 5],
      // 国道（JP:national）のみ表示し、県道など重複する路線番号は非表示にする
      ["==", ["get", "network"], "JP:national"]
    ]);
  }

  // 学校・公園・公共施設・空港・港等、主要施設のラベルを「病院ラベル」と同じ見た目
  // （丸い点＋太字ラベルを点のすぐ下に表示）に統一して強調する
  // ※ 駅（station）はJR/私鉄/新幹線で色・表記を変えたいため、こちらではなく
  // 　OpenStreetMap Overpass経由の専用レイヤー（customizeStationLabels相当）で扱う
  const BASE_POIS_EXCLUDE_KINDS = ["station", "school", "university", "park", "post_office", "townhall", "aerodrome", "ferry_terminal", "museum", "stadium", "zoo"];
  const EMPHASIZED_POI_KINDS = ["school", "university", "park", "post_office", "townhall", "aerodrome", "ferry_terminal", "museum", "stadium", "zoo"];

  // 丸い点アイコンをその場で生成する（画像ファイルのアップロード不要）
  function ensureDotIcon(mlMap, id, color) {
    if (mlMap.hasImage(id)) return;
    const size = 16;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 1.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    mlMap.addImage(id, ctx.getImageData(0, 0, size, size));
  }

  function customizeMajorPoiLabels(mlMap) {
    currentMlMapForLabels = mlMap;
    if (!mlMap || !mlMap.getLayer || !mlMap.getLayer("pois")) return;

    const poisLayerDef = mlMap.getStyle().layers.find((l) => l.id === "pois");
    if (!poisLayerDef) return;

    // 元のpoisレイヤーからは対象カテゴリを除外し、二重に表示されないようにする
    const originalFilter = mlMap.getFilter("pois");
    mlMap.setFilter("pois", [
      "all",
      originalFilter,
      ["!", ["in", ["get", "kind"], ["literal", BASE_POIS_EXCLUDE_KINDS]]]
    ]);

    if (mlMap.getLayer("custom_major_poi_label")) return; // 二重登録防止

    ensureDotIcon(mlMap, "dot_park", "#20834D");
    ensureDotIcon(mlMap, "dot_facility", "#6A5B8F");
    ensureDotIcon(mlMap, "dot_airport", "#0097a7");
    ensureDotIcon(mlMap, "dot_port", "#4fc3f7");
    ensureDotIcon(mlMap, "dot_postoffice", "#e53935");
    ensureDotIcon(mlMap, "dot_townhall", "#616161");
    ensureDotIcon(mlMap, "dot_school", "#ef6c00");

    // ※ このレイヤーはあえて一番最後（＝道路・鉄道より上）に追加することで、
    // 　主要施設ラベルが道路・鉄道の色の上に重なって表示されるようにしている
    mlMap.addLayer({
      id: "custom_major_poi_label",
      type: "symbol",
      source: poisLayerDef.source,
      "source-layer": poisLayerDef["source-layer"],
      minzoom: 11, // 元のpoisレイヤーより広い範囲（少しズームアウトした状態）から表示する
      // ※ 文字ラベル（text-field）はこのレイヤーでは常に非表示にし、Leaflet側
      // 　（renderOverlayLabelsOnLeaflet / isInsideOtherFacilityBranch）で除外した
      // 　「簡易郵便局」「◯◯内郵便局」等も、この点（アイコン）レイヤー自体は
      // 　kindのみでフィルタしていたため点だけ残って見える不具合があった。
      // 　そのため、このレイヤーの表示条件にも同じ除外ルールを反映する。
      filter: [
        "all",
        ["in", ["get", "kind"], ["literal", EMPHASIZED_POI_KINDS]],
        ["!", [
          "all",
          ["==", ["get", "kind"], "post_office"],
          ["any",
            ["in", "簡易郵便局", ["coalesce", ["get", "name"], ""]],
            ["in", "内郵便局", ["coalesce", ["get", "name"], ""]],
            ["in", "ヤマト運輸", ["coalesce", ["get", "name"], ""]]
          ]
        ]]
      ],
      layout: {
        "icon-image": [
          "match", ["get", "kind"],
          "park", "dot_park",
          "aerodrome", "dot_airport",
          "ferry_terminal", "dot_port",
          "post_office", "dot_postoffice",
          "townhall", "dot_townhall",
          "school", "dot_school",
          "university", "dot_school",
          "dot_facility"
        ],
        "icon-size": 0.9,
        // このレイヤーが対象とする種別（EMPHASIZED_POI_KINDS）は全て
        // renderOverlayLabelsOnLeaflet()側（Leaflet）で文字ラベルを描画するため、
        // ここでは点（アイコン）のみを表示し、文字は常に非表示にする
        "text-field": "",
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 11, 11, 15, 15, 19, 20],
        "text-offset": [0, 0.6],
        "text-anchor": "top",
        "text-max-width": 8
      },
      paint: {
        "text-color": [
          "match", ["get", "kind"],
          "park", "#20834D",
          "aerodrome", "#0097a7",
          "ferry_terminal", "#4fc3f7",
          "#6A5B8F"
        ],
        "text-halo-color": "#ffffff",
        "text-halo-width": 2
      }
    });
  }

  // 国道・県道・高速道路・主要幹線道路の色をカスタマイズする（config.jsのONSEN_ROAD_COLOR_CONFIGで色指定）
  // ※ 新しいレイヤーを重ねるのではなく、既存のroads_major / roads_highwayレイヤー自体の色を
  // 　直接書き換えることで、重ね順の問題で色が反映されない事態を避けている
  function customizeRoadColors(mlMap) {
    if (!mlMap || !mlMap.getLayer) return;
    const cfg = window.ONSEN_ROAD_COLOR_CONFIG || {};

    // 高速・有料道路（Protomaps上は kind:"highway" として単独レイヤーになっている）
    if (cfg.expressway && mlMap.getLayer("roads_highway")) {
      mlMap.setPaintProperty("roads_highway", "line-color", cfg.expressway);
    }

    // Protomapsの道路データは「国道」「県道」「その他幹線道路」を色分けしていないため、
    // 路線番号（network）タグを見て、既存レイヤーの色そのものを条件分岐で書き換える
    if (mlMap.getLayer("roads_major") && (cfg.national || cfg.prefectural || cfg.majorOther)) {
      mlMap.setPaintProperty("roads_major", "line-color", [
        "case",
        ["==", ["get", "network"], "JP:national"], cfg.national || "#ffffff",
        ["all", ["has", "network"], ["in", "JP:prefectural", ["get", "network"]]], cfg.prefectural || "#ffffff",
        cfg.majorOther || "#ffffff"
      ]);
    }
  }

  // ------------------------------------------------------------------
  // 病院ポイント・鉄道路線種別・交差点名のカスタムオーバーレイ
  // （Protomapsの基本地図データには病院の地点情報、JR/私鉄/地下鉄等の鉄道種別の区別、
  // 　交差点名の表示が無いため、OpenStreetMapのOverpass APIから表示範囲内のデータを
  // 　都度取得して重ねて表示する）
  // ------------------------------------------------------------------
  const overpassFetchedCells = new Set();
  const overpassHospitalFeatures = new Map(); // id -> GeoJSON Feature
  const overpassRailFeatures = new Map(); // id -> GeoJSON Feature
  const overpassIntersectionFeatures = new Map(); // id -> GeoJSON Feature
  const overpassStationFeatures = new Map(); // id -> GeoJSON Feature
  const overpassFacilityFeatures = new Map(); // id -> GeoJSON Feature

  // ※ 交差点・IC/JCTは、MapLibre側のGeoJSONソースに正しくデータを渡しても
  // 　なぜか描画されない現象が続いたため、動作実績のあるLeafletネイティブの
  // 　マーカー（温泉ピンと同じ仕組み）で直接描画する。
  // 　駅名・病院名・主要施設名のラベルについても、同じ仕組みを使って
  // 　「優先度が低いものから間引いて重なりを防ぐ」処理を一括で行う。
  let overpassLabelLeafletLayer = null;
  // 主要施設ラベルの間引き処理では、Protomaps基本地図データ側にしかない
  // カテゴリ（美術館・博物館・動物園・小中高等学校・大学）も対象にするため、
  // そのためのmlMap参照を保持しておく（setupOverpassOverlay呼び出し時に設定）
  let currentMlMapForLabels = null;
  // ズーム終了（zoomend）とタイル読み込み安定後（idle）の両方からラベル再描画がトリガーされるが、
  // ピンチ操作などで両方が短時間に連続発生すると同じ重い処理が2回走ってしまうため、
  // タイマーを共有し、短時間の連続発生を1回の再描画にまとめる
  let overlayLabelRenderTimer = null;
  function scheduleOverlayLabelRender(delayMs) {
    clearTimeout(overlayLabelRenderTimer);
    overlayLabelRenderTimer = setTimeout(() => renderOverlayLabelsOnLeaflet(), delayMs);
  }

  // Protomaps基本地図データ（poisレイヤー）側にしかない「美術館・博物館・動物園・学校・大学」を、
  // 現在読み込み済みのタイルから取得する（範囲外や未読み込みタイルの分は対象外になる）
  function getNativePoiLabelCandidates() {
    const mlMap = currentMlMapForLabels;
    const results = [];
    if (!mlMap || !mlMap.getLayer || !mlMap.getLayer("pois") || !mlMap.querySourceFeatures) return results;
    try {
      const poisLayerDef = mlMap.getStyle().layers.find((l) => l.id === "pois");
      if (!poisLayerDef) return results;
      // ※ EMPHASIZED_POI_KINDS（基本地図データ側で強調表示している種別）を全て対象にする。
      // 　一部だけをこちらの優先度システムに乗せると、残りが基本地図データ側の独自の
      // 　重なり回避ロジックのまま動いてしまい、両者が互いを知らずに重なってしまうため。
      const feats = mlMap.querySourceFeatures(poisLayerDef.source, {
        sourceLayer: poisLayerDef["source-layer"],
        filter: ["in", ["get", "kind"], ["literal", EMPHASIZED_POI_KINDS]]
      });
      const seen = new Set();
      const TIER_BY_KIND = {
        // ①: 空港・港
        aerodrome: 1, ferry_terminal: 1,
        // ②: 美術館・博物館・動物園・スタジアム・役場（市区町村役所）等
        museum: 2, zoo: 2, stadium: 2, townhall: 2,
        // ③: 小中高等学校・大学・公園
        school: 3, university: 3, park: 3
        // 郵便局（post_office）は⑤（デフォルト）。数が非常に多く目立ちすぎるため、
        // 他の④（その他）よりもさらに一段優先度を下げている
      };
      feats.forEach((f) => {
        const name = f.properties?.name;
        const geom = f.geometry;
        if (!name || !geom || geom.type !== "Point") return;
        const [lon, lat] = geom.coordinates;
        const key = `${name}|${lon.toFixed(4)}|${lat.toFixed(4)}`;
        if (seen.has(key)) return;
        seen.add(key);
        const kind = f.properties?.kind;
        const tier = TIER_BY_KIND[kind] ?? 5;
        results.push({ name, lat, lon, tier, kind });
      });
    } catch (err) {
      console.warn("基本地図データ側の主要施設ラベル取得に失敗しました:", err);
    }
    return results;
  }

  // 優先度（数字が小さいほど優先＝重なった時に残る）
  //  1: 駅／IC・JCT／交差点名／空港／港／道の駅
  //  2: 病院／水族館／バスターミナル／大型商業施設（モール・百貨店・大型スーパー）／美術館・博物館・動物園／スタジアム／役場（市区町村役所） 等
  //  3: 大学・専門学校・小中高等学校・公園／警察署／消防署
  //  4: 寺院・神社／公民館・コミュニティセンター／銀行／市場／スポーツセンター／ダム／その他
  //  5: 郵便局（数が非常に多く目立ちすぎるため、他よりさらに優先度を下げている）
  function renderOverlayLabelsOnLeaflet() {
    if (!leafletMap || !window.L) return;
    if (!overpassLabelLeafletLayer) {
      overpassLabelLeafletLayer = L.layerGroup().addTo(leafletMap);
    } else {
      overpassLabelLeafletLayer.clearLayers();
    }

    // ズームレベル10以下（広域表示）まで縮小している間は、主要施設ラベル・名称バッジは一切表示しない
    if (leafletMap.getZoom() <= 10) return;

    const kx = 111320 * Math.cos((leafletMap.getCenter().lat * Math.PI) / 180);
    const ky = 110540;
    const distanceMeters = (lat1, lon1, lat2, lon2) => {
      const dx = (lon2 - lon1) * kx;
      const dy = (lat2 - lat1) * ky;
      return Math.sqrt(dx * dx + dy * dy);
    };

    // ---- ①-a: IC/JCT・交差点（上り線・下り線などの重複を距離でまとめる） ----
    const MERGE_DISTANCE_METERS = 2200;
    const groupsByName = new Map();
    overpassIntersectionFeatures.forEach((f) => {
      const coords = f.geometry?.coordinates;
      const name = f.properties?.name;
      if (!coords || !name) return;
      const [lon, lat] = coords;
      if (!groupsByName.has(name)) groupsByName.set(name, []);
      const groupList = groupsByName.get(name);
      const nearby = groupList.find((g) => distanceMeters(g.lat, g.lon, lat, lon) <= MERGE_DISTANCE_METERS);
      if (nearby) {
        nearby.lat = (nearby.lat * nearby.count + lat) / (nearby.count + 1);
        nearby.lon = (nearby.lon * nearby.count + lon) / (nearby.count + 1);
        nearby.count += 1;
      } else {
        groupList.push({ name, category: f.properties?.category, lat, lon, count: 1 });
      }
    });

    // ---- 表示候補を1つのリストにまとめる（tier, subTier, name, lat, lon, render関数） ----
    const candidates = [];

    groupsByName.forEach((groupList) => {
      groupList.forEach((g) => {
        const isInterchange = g.category === "interchange";
        candidates.push({
          tier: 1,
          subTier: isInterchange ? 0 : 1,
          weight: -g.count, // まとめた点数が多い＝より確実・主要な地点を優先
          name: g.name,
          lat: g.lat,
          lon: g.lon,
          render: () =>
            `<div class="intersection-badge${isInterchange ? " intersection-badge-ic" : ""}">${escapeHtml(g.name)}</div>`
        });
      });
    });

    // ---- ①-b: 駅（新幹線＞JR＞私鉄＞路面電車＞地下鉄・その他） ----
    overpassStationFeatures.forEach((f) => {
      const coords = f.geometry?.coordinates;
      const name = f.properties?.name;
      if (!coords || !name) return;
      const [lon, lat] = coords;
      const category = f.properties?.category;
      const railColor = railCategoryColor(category);
      candidates.push({
        tier: 1,
        subTier: 2 + (STATION_CATEGORY_SUBPRIORITY[category] ?? 4),
        weight: 0,
        name,
        lat,
        lon,
        // ※ 主要施設ラベルと表示様式（太さ・縁どり・文字サイズ）は統一しつつ、
        // 　文字色だけは路線種別（JR・新幹線・私鉄・路面電車・地下鉄等）の色に統一する
        render: (fontSizePx) =>
          `<div class="facility-label" style="font-size:${fontSizePx}px;color:${railColor}">${escapeHtml(name)}</div>`
      });
    });

    // ---- ②: 病院（総合病院・大学病院などの地域中枢病院） ----
    overpassHospitalFeatures.forEach((f) => {
      const coords = f.geometry?.coordinates;
      const rawName = f.properties?.name;
      if (!coords || !rawName) return;
      const [lon, lat] = coords;
      const name = simplifyHospitalName(rawName);
      candidates.push({
        tier: 2,
        subTier: 2,
        weight: 0,
        name,
        lat,
        lon,
        // 病院は実際の敷地が広く、構内の郵便局等（文字数が短く重なり判定の矩形も小さい）が
        // 近くにあっても重なり判定上は干渉しないことがあるため、周囲に余白を広めに確保して
        // 構内の施設より病院名を優先する
        extraMarginPx: 55,
        render: (fontSizePx) =>
          `<div class="facility-label facility-label-hospital" style="font-size:${fontSizePx}px">${escapeHtml(name)}</div>`
      });
    });

    // ---- ②〜④: 道の駅・大型商業施設・寺社・警察・消防・銀行等（OSMタグから判定した施設） ----
    const FACILITY_SUBCATEGORY_CLASS = {
      roadstation: "facility-label-roadstation",
      police: "facility-label-police",
      fire_station: "facility-label-firestation",
      college: "facility-label-school",
      shopping: "facility-label-shopping"
    };
    overpassFacilityFeatures.forEach((f) => {
      const coords = f.geometry?.coordinates;
      const rawName = f.properties?.name;
      if (!coords || !rawName) return;
      const subcategory = f.properties?.subcategory;
      if (subcategory === "childcare") return; // 保育園・幼稚園は主要施設ラベルから除外する（古いキャッシュ対策）
      if (subcategory === "bank" && isInsideOtherFacilityBranch(rawName)) return; // 施設内銀行は除外
      const [lon, lat] = coords;
      const name = subcategory === "college" ? simplifySchoolName(rawName) : rawName;
      const tier = facilitySubcategoryTier(subcategory);
      const extraClass = FACILITY_SUBCATEGORY_CLASS[subcategory] || "";
      candidates.push({
        tier,
        subTier: 5,
        weight: 0,
        name,
        lat,
        lon,
        render: (fontSizePx) =>
          `<div class="facility-label${extraClass ? " " + extraClass : ""}" style="font-size:${fontSizePx}px">${escapeHtml(name)}</div>`
      });
    });

    // ---- 手動追加の施設（OpenStreetMap側にタグが無い／不足している店舗等を、config.jsで直接指定） ----
    // config.js の window.ONSEN_MANUAL_FACILITIES に { name, lat, lon, category } を追加すると、
    // OSMのタグ付け状況に関係なく常に主要施設ラベルとして表示される。
    const MANUAL_FACILITY_TIER = { shopping: 2, hospital: 2, school: 3, other: 4 };
    const MANUAL_FACILITY_CLASS = {
      shopping: "facility-label-shopping",
      hospital: "facility-label-hospital",
      school: "facility-label-school",
      other: ""
    };
    (window.ONSEN_MANUAL_FACILITIES || []).forEach((f) => {
      if (!f || !f.name || typeof f.lat !== "number" || typeof f.lon !== "number") return;
      const category = MANUAL_FACILITY_CLASS.hasOwnProperty(f.category) ? f.category : "other";
      const tier = MANUAL_FACILITY_TIER[category];
      const extraClass = MANUAL_FACILITY_CLASS[category];
      candidates.push({
        tier,
        subTier: 5,
        weight: 0,
        name: f.name,
        lat: f.lat,
        lon: f.lon,
        extraMarginPx: category === "hospital" ? 55 : 0,
        render: (fontSizePx) =>
          `<div class="facility-label${extraClass ? " " + extraClass : ""}" style="font-size:${fontSizePx}px">${escapeHtml(f.name)}</div>`
      });
    });

    // ---- ②③④: 美術館・博物館・動物園・学校・大学・公園・郵便局・役場・空港・港等（Protomaps基本地図データ由来） ----
    const NATIVE_POI_KIND_CLASS = {
      park: "facility-label-park",
      aerodrome: "facility-label-aerodrome",
      ferry_terminal: "facility-label-port",
      post_office: "facility-label-postoffice",
      townhall: "facility-label-townhall",
      school: "facility-label-school",
      university: "facility-label-school"
    };
    getNativePoiLabelCandidates().forEach((n) => {
      if (n.kind === "post_office" && isInsideOtherFacilityBranch(n.name)) return; // 施設内郵便局は除外
      const extraClass = NATIVE_POI_KIND_CLASS[n.kind] || "";
      const name = (n.kind === "school" || n.kind === "university") ? simplifySchoolName(n.name) : n.name;
      candidates.push({
        tier: n.tier,
        subTier: 5,
        weight: 0,
        name,
        lat: n.lat,
        lon: n.lon,
        render: (fontSizePx) =>
          `<div class="facility-label${extraClass ? " " + extraClass : ""}" style="font-size:${fontSizePx}px">${escapeHtml(name)}</div>`
      });
    });

    // ---- 優先度順に並べ、画面上の矩形が重ならないものだけ順次採用していく ----
    // 　ズームアウトするほど画面上の間隔が狭くなり重なりやすくなるため、
    // 　優先度の低いものから間引かれ、ズームインすれば順次表示されるようになる。
    const zoom = leafletMap.getZoom();
    const sorted = candidates.slice().sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.subTier !== b.subTier) return a.subTier - b.subTier;
      return a.weight - b.weight;
    });
    // 主要施設ラベルの文字サイズ（郵便局等の基本地図データと同じズーム連動サイズ）
    const fontSizePx = Math.round(interpolateZoomValue(zoom, NATIVE_LABEL_SIZE_STOPS) * 10) / 10;
    const sizeScale = fontSizePx / 12; // 重なり判定の矩形サイズも文字サイズに合わせて拡大縮小する
    const CHAR_WIDTH_PX = 13 * sizeScale; // 日本語1文字あたりの概算幅
    const PADDING_X_PX = 18 * sizeScale;
    const HEIGHT_PX = 22 * sizeScale;
    const MARGIN_PX = 6 * sizeScale; // ラベル同士の最低限のすき間
    const placedBoxes = [];
    const visible = [];
    sorted.forEach((g) => {
      const pt = leafletMap.project([g.lat, g.lon], zoom);
      // extraMarginPx: 病院など、実際の敷地が広く構内の小さな施設より優先したいものに
      // 追加の余白を持たせ、重なり判定の矩形を広げるためのオプション項目（未指定なら0）
      const extraMargin = g.extraMarginPx || 0;
      const halfW = (g.name.length * CHAR_WIDTH_PX + PADDING_X_PX) / 2 + MARGIN_PX + extraMargin;
      const halfH = HEIGHT_PX / 2 + MARGIN_PX + extraMargin;
      const box = { x1: pt.x - halfW, y1: pt.y - halfH, x2: pt.x + halfW, y2: pt.y + halfH };
      const overlaps = placedBoxes.some(
        (p) => box.x1 < p.x2 && box.x2 > p.x1 && box.y1 < p.y2 && box.y2 > p.y1
      );
      if (!overlaps) {
        placedBoxes.push(box);
        visible.push(g);
      }
    });

    visible.forEach((g) => {
      const icon = L.divIcon({
        className: "intersection-badge-wrap",
        html: g.render(fontSizePx),
        iconSize: [0, 0]
      });
      L.marker([g.lat, g.lon], { icon, interactive: false }).addTo(overpassLabelLeafletLayer);
    });
  }

  // 駅・鉄道路線などの取得済みデータをブラウザ内（localStorage）に保存しておき、
  // ページを再読み込みしても、一度読み込んだ範囲はゼロからやり直さずに済むようにする
  const OVERPASS_CACHE_STORAGE_KEY = "yunoshirube_map_overpass_cache_v16";

  function loadOverpassCacheFromStorage() {
    try {
      const raw = localStorage.getItem(OVERPASS_CACHE_STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      (data.hospitals || []).forEach((f) => overpassHospitalFeatures.set(f.id, f));
      (data.stations || []).forEach((f) => overpassStationFeatures.set(f.id, f));
      (data.intersections || []).forEach((f) => overpassIntersectionFeatures.set(f.id, f));
      (data.facilities || []).forEach((f) => overpassFacilityFeatures.set(f.id, f));
      (data.rail || []).forEach((f) => overpassRailFeatures.set(f.id, f));
      (data.fetchedCells || []).forEach((c) => overpassFetchedCells.add(c));
    } catch (err) {
      console.warn("地図データのキャッシュ読み込みに失敗しました:", err);
    }
  }

  function saveOverpassCacheToStorage() {
    try {
      const data = {
        hospitals: Array.from(overpassHospitalFeatures.values()),
        stations: Array.from(overpassStationFeatures.values()),
        intersections: Array.from(overpassIntersectionFeatures.values()),
        facilities: Array.from(overpassFacilityFeatures.values()),
        rail: Array.from(overpassRailFeatures.values()),
        fetchedCells: Array.from(overpassFetchedCells)
      };
      localStorage.setItem(OVERPASS_CACHE_STORAGE_KEY, JSON.stringify(data));
    } catch (err) {
      // 保存容量オーバー等は無視する（次にアクセスした際は通常通りAPIから再取得される）
      console.warn("地図データのキャッシュ保存に失敗しました:", err);
    }
  }

  // ページ読み込み時に、前回までに取得済みのデータがあれば先に復元しておく
  loadOverpassCacheFromStorage();

  // 交差点名バッジ用の角丸アイコンをその場で生成する（画像ファイルのアップロード不要）
  function ensureBadgeIcon(mlMap, id, color) {
    if (mlMap.hasImage(id)) return;
    const w = 24, h = 14, r = 4;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(r, 0);
    ctx.arcTo(w, 0, w, h, r);
    ctx.arcTo(w, h, 0, h, r);
    ctx.arcTo(0, h, 0, 0, r);
    ctx.arcTo(0, 0, w, 0, r);
    ctx.closePath();
    ctx.fill();
    const imgData = ctx.getImageData(0, 0, w, h);
    mlMap.addImage(id, imgData, {
      stretchX: [[r, w - r]],
      stretchY: [[r, h - r]],
      content: [r, r, w - r, h - r]
    });
  }

  // 鉄道の種別（JR線／新幹線／私鉄／地下鉄／路面電車／その他）をOSMタグから推定する
  // ※ 駅構内・操車場の線路などはoperator（運行会社）タグが付いていないことが多く、
  // 　その場合はJR線として扱う（無タグ路線は私鉄よりJR線であるケースの方が圧倒的に多いため）
  // unknownDefault: operator/networkタグが全く無い場合にどちらへ倒すか（nullなら判定不能として扱う）。
  function classifyRailCategory(tags, unknownDefault = "jr") {
    tags = tags || {};
    const operator = tags.operator || "";
    const network = tags.network || "";
    const railway = tags.railway || "";
    if (tags.highspeed === "yes" || /新幹線/.test(operator) || /新幹線/.test(network)) return "shinkansen";
    if (railway === "subway") return "subway";
    if (railway === "tram" || railway === "light_rail") return "tram";
    if (railway === "monorail" || railway === "funicular" || railway === "narrow_gauge") return "other";

    const jrPattern = /(JR|Ｊ Ｒ|Ｊ・Ｒ)|東日本旅客鉄道|西日本旅客鉄道|東海旅客鉄道|九州旅客鉄道|北海道旅客鉄道|四国旅客鉄道|日本貨物鉄道/i;
    if (jrPattern.test(operator) || jrPattern.test(network)) return "jr";

    // 明確に私鉄・第三セクターと分かる場合のみ「私鉄」に分類する
    if (!operator && !network) return unknownDefault;
    return "private";
  }

  // 点(lon,lat)から線分(ax,ay)-(bx,by)までのおおよその距離をメートルで求める
  // （日本国内程度の範囲であれば十分な精度の簡易な平面近似）
  function pointToSegmentMeters(lon, lat, ax, ay, bx, by) {
    const latRad = (lat * Math.PI) / 180;
    const kx = 111320 * Math.cos(latRad);
    const ky = 110540;
    const px = lon * kx, py = lat * ky;
    const axp = ax * kx, ayp = ay * ky;
    const bxp = bx * kx, byp = by * ky;
    const dx = bxp - axp, dy = byp - ayp;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq === 0 ? 0 : ((px - axp) * dx + (py - ayp) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const cx = axp + t * dx, cy = ayp + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  // 駅にoperator/networkタグが無く種別を判定できない場合、
  // すぐ近くを通っている鉄道路線（既に判定済みのway）の種別を借りて推定する
  // （＝同じ線路の上にある駅は同じ色になるようにする）
  function inferStationCategoryFromNearbyRail(lon, lat, maxDistanceMeters = 120) {
    let best = null;
    let bestDist = Infinity;
    overpassRailFeatures.forEach((feature) => {
      const coords = feature.geometry?.coordinates;
      if (!Array.isArray(coords)) return;
      for (let i = 0; i < coords.length - 1; i++) {
        const d = pointToSegmentMeters(lon, lat, coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]);
        if (d < bestDist) {
          bestDist = d;
          best = feature.properties?.category;
        }
      }
    });
    return bestDist <= maxDistanceMeters ? best : null;
  }

  // 駅の種別を判定する（タグから判定できない場合は、近くの路線から推定し、
  // それでも分からない場合のみ最終手段としてfallbackCategoryを使う）
  function classifyStationCategory(tags, lon, lat, fallbackCategory = "private") {
    const tagCategory = classifyRailCategory(tags, null);
    if (tagCategory) return tagCategory;
    const inferred = inferStationCategoryFromNearbyRail(lon, lat);
    if (inferred) return inferred;
    return fallbackCategory;
  }

  // 駅名ラベルの表示テキストを作る（末尾に「駅」を付ける。すでに付いている場合は二重に付けない）
  function formatStationName(name, category) {
    let label = name || "";
    if (!/駅$/.test(label)) label += "駅";
    return label;
  }

  // 郵便局・銀行の主要施設ラベル除外ルール：
  // ・簡易郵便局（規模の小さい郵便局）は、単独の建物であっても対象外とする
  // ・ヤマト運輸など宅配便業者の営業所は郵便局ではないため対象外とする
  // ・「◯◯病院内郵便局」「イオン◯◯店内郵便局」「◯◯内銀行」のように、病院や商業施設
  // 　などの構内（出張所・ATM等）にある郵便局・銀行は、親となる施設に付随するものとして対象外とする
  function isInsideOtherFacilityBranch(name) {
    if (!name) return false;
    if (name.indexOf("簡易郵便局") !== -1) return true;
    if (name.indexOf("ヤマト運輸") !== -1) return true;
    if (/内郵便局$/.test(name)) return true;
    if (/内銀行$/.test(name)) return true;
    return false;
  }

  // 「学校法人◯◯学園」「独立行政法人◯◯機構」「◯◯県立」「◯◯市立」など、
  // 施設名の前に付く法人格・行政区分の接頭辞を取り除くための共通ヘルパー
  function stripInstitutionPrefix(name) {
    if (!name) return name;
    let s = name;
    const corpPrefixRe = /^(学校法人|準学校法人|独立行政法人|地方独立行政法人|国立大学法人|公立大学法人|一般財団法人|公益財団法人|社会医療法人|医療法人社団|医療法人財団|医療法人|社会福祉法人|宗教法人)/;
    while (corpPrefixRe.test(s)) {
      s = s.replace(corpPrefixRe, "");
    }
    // 「◯◯県立」「◯◯市立」のような、都道府県・市区町村名＋「立」の接頭辞を除去する
    s = s.replace(/^[^立]{1,8}?(都|道|府|県|市|区|町|村)立/, "");
    return s || name;
  }

  // 小学校・中学校・高校・大学・専門学校の名称から、上記の接頭辞に加えて
  // 「◯◯学園◯◯高等学校」のような学園名の重複も除き、「◯◯高校」のような簡潔な表記にする
  function simplifySchoolName(name) {
    if (!name) return name;
    let s = stripInstitutionPrefix(name);
    // 学園名が本体名の前後で重複している場合（例：明誠学園明誠高等学校）は前半を除去する
    s = s.replace(/^(.{1,6})学園(?=\1)/, "");
    // 重複していない「◯◯学園」接頭辞も、後ろに校種が続く場合は除去する
    s = s.replace(/^.{1,10}?学園(?=.{2,}(?:小学校|中学校|高等学校|高校|大学|専門学校)$)/, "");
    // 「高等学校」は「高校」という簡潔な表記にする
    s = s.replace(/高等学校$/, "高校");
    return s || name;
  }

  // 病院名から上記の接頭辞を除き、「◯◯大学医学部附属病院」のような長い正式名称は
  // 「◯◯大学病院」のような簡潔な表記にする
  function simplifyHospitalName(name) {
    if (!name) return name;
    let s = stripInstitutionPrefix(name);
    s = s.replace(/(大学|医科大学)(?:医学部)?附属病院$/, "$1病院");
    // 「中央病院」は地域では「県立中央病院」として呼ばれているため、この名称のみ表記を固定する
    if (s === "中央病院") s = "県立中央病院";
    return s || name;
  }

  // 道の駅の判定。
  // ※ 以前は`tags.michinoeki`タグの有無で判定していたが、実際のOSMデータでは
  // 　このタグはほとんど使われておらず（道の駅はSA/PAと同じhighway=services／rest_areaで
  // 　登録され、施設名に「道の駅」を含むのが実際の慣習）、それが原因で道の駅がほとんど
  // 　検出できていなかった。そのため、michinoekiタグに加えて名称による判定も行う。
  function isRoadstationTags(tags) {
    if (!tags) return false;
    if (tags.michinoeki) return true;
    if ((tags.highway === "services" || tags.highway === "rest_area") && tags.name && tags.name.indexOf("道の駅") !== -1) {
      return true;
    }
    return false;
  }

  // Protomapsの基本地図データ（poisレイヤー）には含まれない施設カテゴリをOSMタグから判定する
  // ※ 保育園・幼稚園（kindergarten/childcare）は主要施設ラベルの対象外とする
  function classifyExtraFacility(tags) {
    if (!tags) return null;
    if (isRoadstationTags(tags)) return "roadstation"; // 道の駅
    if (
      (tags.amenity === "place_of_worship" && (tags.religion === "buddhist" || tags.religion === "shinto")) ||
      tags.shop === "mall" ||
      tags.shop === "department_store" ||
      tags.shop === "supermarket" ||
      tags.amenity === "police" ||
      tags.amenity === "fire_station" ||
      tags.amenity === "college" ||
      tags.amenity === "community_centre" ||
      tags.amenity === "bank" ||
      tags.amenity === "bus_station" ||
      tags.amenity === "marketplace" ||
      tags.leisure === "sports_centre" ||
      tags.tourism === "aquarium" ||
      tags.waterway === "dam"
    ) {
      return "facility";
    }
    return null;
  }

  // classifyExtraFacility()は表示アイコン・色分け用の大まかな分類（"roadstation"/"facility"）だが、
  // 主要施設ラベルの重なり対策（優先度付け）にはもう少し細かい種別が必要なため、別途判定する
  function classifyExtraFacilitySubcategory(tags) {
    if (!tags) return null;
    if (isRoadstationTags(tags)) return "roadstation";
    if (tags.amenity === "place_of_worship" && (tags.religion === "buddhist" || tags.religion === "shinto")) return "worship";
    if (tags.shop === "mall" || tags.shop === "department_store" || tags.shop === "supermarket") return "shopping";
    if (tags.amenity === "police") return "police";
    if (tags.amenity === "fire_station") return "fire_station";
    if (tags.amenity === "college") return "college";
    if (tags.amenity === "community_centre") return "community_centre";
    if (tags.amenity === "bank") return "bank";
    if (tags.amenity === "bus_station") return "bus_station";
    if (tags.amenity === "marketplace") return "marketplace";
    if (tags.leisure === "sports_centre") return "sports_centre";
    if (tags.tourism === "aquarium") return "aquarium";
    if (tags.waterway === "dam") return "dam";
    return null;
  }

  // 主要施設ラベルの表示優先度（数字が小さいほど優先＝重なった時に残る）
  // ①駅・IC/JCT・交差点名・空港・港・道の駅　②病院・水族館・バスターミナル・大型商業施設等　③学校・警察・消防　④その他　⑤郵便局
  function facilitySubcategoryTier(subcategory) {
    switch (subcategory) {
      case "roadstation":
        return 1;
      case "aquarium":
      case "bus_station":
      case "shopping":
        return 2;
      case "college":
      case "police":
      case "fire_station":
        return 3;
      default:
        return 4; // worship / community_centre / bank / marketplace / sports_centre / dam 等
    }
  }
  const STATION_CATEGORY_SUBPRIORITY = { shinkansen: 0, jr: 1, private: 2, tram: 3, subway: 4, other: 4 };

  // 主要施設ラベルの文字サイズを、郵便局など基本地図データ側のPOIラベルと同じ大きさ
  // （ズームレベルに応じて11px〜20pxに拡大縮小するスタイル）に統一するためのヘルパー
  function interpolateZoomValue(zoom, stops) {
    if (zoom <= stops[0][0]) return stops[0][1];
    for (let i = 0; i < stops.length - 1; i++) {
      const [z0, v0] = stops[i];
      const [z1, v1] = stops[i + 1];
      if (zoom <= z1) {
        const t = (zoom - z0) / (z1 - z0);
        return v0 + t * (v1 - v0);
      }
    }
    return stops[stops.length - 1][1];
  }
  // customizeMajorPoiLabels()のtext-size（zoom 11→11px, 15→15px, 19→20px）と揃えている
  const NATIVE_LABEL_SIZE_STOPS = [[11, 11], [15, 15], [19, 20]];

  function railCategoryColor(category) {
    const cfg = window.ONSEN_ROAD_COLOR_CONFIG || {};
    const defaults = {
      jr: "#283593",       // 藍色
      shinkansen: "#1e88e5", // 青色
      private: "#7e57c2",   // 紫色
      subway: "#795548",    // 茶色
      tram: "#9ccc65",      // 黄緑色
      other: "#a7b1b3"      // 色分けなし（地図の標準色のまま）
    };
    const cfgKeyMap = {
      jr: "railJr", shinkansen: "railShinkansen", private: "railPrivate",
      subway: "railSubway", tram: "railTram", other: "railOther"
    };
    const cfgValue = cfg[cfgKeyMap[category]];
    return cfgValue || defaults[category];
  }

  function overpassBboxKey(bbox) {
    // 0.15度単位のグリッドでキャッシュキーを作り、同じ範囲を何度も取得しないようにする
    // （細かすぎるとパン操作のたびに通信が発生して重くなるため、少し広めのマス目にしている）
    const round = (v) => Math.floor(v / 0.15) * 0.15;
    return [round(bbox[1]), round(bbox[0]), round(bbox[3]), round(bbox[2])].join(",");
  }

  // 病院（zoom13〜）・交差点や大型商業施設等（zoom14〜）は、ズームレベルによって
  // クエリに含まれる内容が変わる。そのため「取得済みセル」をズームを問わず1つのフラグで
  // 管理していると、例えばズーム11〜12で一度訪れたセルは、その後どれだけズームインしても
  // 病院や大型商業施設が一切取得されない（＝マップに反映されない）という不具合が起きていた。
  // これを防ぐため、キャッシュキーに「どの段階まで取得済みか」を含める。
  function overpassZoomTier(zoom) {
    if (zoom >= 14) return 14; // 交差点・寺社・大型商業施設・警察消防等まで取得済み
    if (zoom >= 13) return 13; // 病院まで取得済み
    return 11; // 駅・鉄道・IC/JCT・道の駅のみ取得済み
  }

  let overpassFetchInProgress = false; // 同時に複数のリクエストが飛んで重くなるのを防ぐ

  // 溜め込みすぎて描画が重くなるのを防ぐため、取得済みデータが一定量を超えたら
  // 一度リセットして、必要な範囲だけ取り直す
  function resetOverpassCacheIfTooLarge(mlMap) {
    const total =
      overpassHospitalFeatures.size +
      overpassRailFeatures.size +
      overpassIntersectionFeatures.size +
      overpassStationFeatures.size +
      overpassFacilityFeatures.size;
    if (total < 4000) return;

    overpassFetchedCells.clear();
    overpassHospitalFeatures.clear();
    overpassRailFeatures.clear();
    overpassIntersectionFeatures.clear();
    overpassStationFeatures.clear();
    overpassFacilityFeatures.clear();

    const empty = { type: "FeatureCollection", features: [] };
    ["custom_hospitals", "custom_rail", "custom_stations", "custom_facilities"].forEach((id) => {
      if (mlMap.getSource(id)) mlMap.getSource(id).setData(empty);
    });
    overpassLabelLeafletLayer?.clearLayers();

    try {
      localStorage.removeItem(OVERPASS_CACHE_STORAGE_KEY);
    } catch (err) {
      // 何もしない
    }
  }

  async function fetchOverpassOverlay(mlMap) {
    if (!mlMap || !mlMap.getBounds) return;
    if (overpassFetchInProgress) return; // 前の取得が終わるまでは新しい取得を始めない
    const zoom = mlMap.getZoom();
    if (zoom < 11) return; // 広域表示時は負荷対策として取得しない

    resetOverpassCacheIfTooLarge(mlMap);

    const b = mlMap.getBounds();
    const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    // ズーム段階（11／13／14）ごとにキーを分けることで、低いズームで先に訪れたセルでも
    // 後からズームインした時に病院・大型商業施設等が改めて取得されるようにする
    const cellKey = overpassBboxKey(bbox) + "@" + overpassZoomTier(zoom);
    if (overpassFetchedCells.has(cellKey)) return;
    // ※ ここでは「取得済み」に登録しない。通信エラーやタイムアウトの際に
    // 　その範囲が永久に再取得されなくなる（＝鉄道が表示されないまま）不具合を防ぐため、
    // 　実際にデータを取得できた場合のみ下で登録する。

    const fetchHospitals = zoom >= 13;
    const fetchIntersections = zoom >= 14;
    // IC/JCT/出入口は高速道路上に点在していて、通常の交差点よりも広域（低いズーム）で見ることが多いため、
    // 通常の交差点より緩いズームレベルから取得する
    const fetchInterchanges = zoom >= 11;
    // 道の駅はTier1（駅・IC/JCTと同じ優先度）に格上げしたため、他の施設（fetchFacilities）より
    // 先に、広域（低いズーム）から取得しておく必要がある
    const fetchRoadstations = zoom >= 11;
    const s = bbox[1], w = bbox[0], n = bbox[3], e = bbox[2];

    let query = "[out:json][timeout:25];(";
    if (fetchHospitals) {
      // 県立中央病院・大学病院などの大きな病院は、点（node）ではなく建物の範囲（way）として
      // 登録されていることが多いため、nodeだけでなくwayも取得する（そうしないと表示が抜けてしまう）
      query += `node["amenity"="hospital"](${s},${w},${n},${e});`;
      query += `way["amenity"="hospital"]["name"](${s},${w},${n},${e});`;
    }
    if (fetchInterchanges) {
      // 高速道路のIC（インターチェンジ）・JCT（ジャンクション）・出入口
      // ※ 地点によっては「name」タグではなく「name:ja」タグだけに登録されていることがあるため、
      // 　name の有無で絞り込まず一旦すべて取得し、名前の取り出しはJS側で行う
      query += `node["highway"="motorway_junction"](${s},${w},${n},${e});`;
    }
    if (fetchIntersections) {
      // 通常の交差点（信号・分岐点）
      query += `node["name"]["highway"="traffic_signals"](${s},${w},${n},${e});`;
      query += `node["name"]["junction"="yes"](${s},${w},${n},${e});`;
    }
    if (fetchRoadstations) {
      // 道の駅は実際のOSMデータ上ではhighway=services／rest_area（高速道路のSA/PAと同じタグ）
      // として登録され、名称に「道の駅」を含むのが実際の慣習のため、それで取得する
      // （michinoekiタグはほぼ使われていないため、一応そちらも保険として残す）
      query += `node["highway"~"^(services|rest_area)$"]["name"](${s},${w},${n},${e});`;
      query += `way["highway"~"^(services|rest_area)$"]["name"](${s},${w},${n},${e});`;
      query += `node["michinoeki"]["name"](${s},${w},${n},${e});`;
      query += `way["michinoeki"]["name"](${s},${w},${n},${e});`;
    }
    // 駅（station/halt）
    // ※ JR・新幹線の主要駅は「点」ではなく「駅舎の範囲（way）」として登録されていることが多いため、
    // 　nodeだけでなくwayも取得し、範囲の中心点を駅の位置として扱う（これをしないとJR・新幹線の
    // 　大きな駅の名前が表示されないことがある）
    query += `node["railway"~"^(station|halt)$"]["name"](${s},${w},${n},${e});`;
    query += `way["railway"~"^(station|halt)$"]["name"](${s},${w},${n},${e});`;
    // 鉄道路線（駅構内の側線・操車場・引込み線等は除外し、本線のみをシンプルな一本線で表示する）
    query += `way["railway"~"^(rail|subway|tram|light_rail|monorail|funicular|narrow_gauge)$"][!"service"](${s},${w},${n},${e});`;
    const fetchFacilities = zoom >= 14; // 種類が多く重くなりやすいので、病院よりさらにズームインしてから取得する
    if (fetchFacilities) {
      // 基本地図データに含まれない施設カテゴリ（寺院・神社・官公庁・警察・消防・銀行等）を追加取得する
      // ※ 道の駅（michinoeki）はTier1のためfetchRoadstations側で別途・より広域から取得済み
      query += `node["amenity"="place_of_worship"]["name"](${s},${w},${n},${e});`;
      // 大型スーパー・ショッピングセンター・ショッピングモール・百貨店
      // ※ これらも建物の範囲（way）として登録されていることが多いため、nodeとwayの両方を取得する。
      // 　また、個別の店舗名（name）ではなく系列名（brand）しか登録されていない地点も
      // 　取りこぼさないよう、["name"]条件は付けずに取得し、名前の判定はJS側で行う
      query += `node["shop"~"^(mall|department_store|supermarket)$"](${s},${w},${n},${e});`;
      query += `way["shop"~"^(mall|department_store|supermarket)$"](${s},${w},${n},${e});`;
      query += `node["amenity"~"^(police|fire_station|college|community_centre|bank|bus_station|marketplace)$"]["name"](${s},${w},${n},${e});`;
      query += `node["leisure"="sports_centre"]["name"](${s},${w},${n},${e});`;
      query += `node["tourism"="aquarium"]["name"](${s},${w},${n},${e});`;
      query += `node["waterway"="dam"]["name"](${s},${w},${n},${e});`;
    }
    query += ");out geom;";

    overpassFetchInProgress = true;
    try {
      const res = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST",
        body: "data=" + encodeURIComponent(query)
      });
      if (!res.ok) return; // 失敗時はoverpassFetchedCellsに登録しないので、次回のmoveendで再取得される
      const data = await res.json();
      overpassFetchedCells.add(cellKey); // ここまで来たら取得成功
      let hospitalsChanged = false;
      let railChanged = false;
      let intersectionsChanged = false;
      let stationsChanged = false;
      let facilitiesChanged = false;

      // ※ 駅の種別を「近くの路線」から推定できるようにするため、
      // 　先に鉄道路線（way）だけを一通り登録してから、駅などその他の要素を処理する
      (data.elements || []).forEach((el) => {
        if (
          el.type === "way" &&
          el.tags?.railway &&
          el.geometry &&
          el.tags.railway !== "station" &&
          el.tags.railway !== "halt"
        ) {
          const id = "r" + el.id;
          if (!overpassRailFeatures.has(id)) {
            overpassRailFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "LineString", coordinates: el.geometry.map((pt) => [pt.lon, pt.lat]) },
              properties: { category: classifyRailCategory(el.tags) }
            });
            railChanged = true;
          }
        }
      });

      (data.elements || []).forEach((el) => {
        // 病院・大型商業施設（モール・百貨店・大型スーパー）は建物の範囲（way）として
        // 登録されていることも多いため、node・wayどちらの場合も中心点を求めて扱う
        const isWayWithGeom = el.type === "way" && Array.isArray(el.geometry) && el.geometry.length;
        let wayLon, wayLat;
        if (isWayWithGeom) {
          wayLon = el.geometry.reduce((sum, pt) => sum + pt.lon, 0) / el.geometry.length;
          wayLat = el.geometry.reduce((sum, pt) => sum + pt.lat, 0) / el.geometry.length;
        }
        // 個別の店舗名（name）が無く、系列名（brand）しか登録されていない地点も
        // 名無しとして捨ててしまわずに、brandタグで代用して表示できるようにする
        const facilityName = el.tags?.name || el.tags?.brand || null;
        const extraFacilityCategory =
          (el.type === "node" || isWayWithGeom) && facilityName ? classifyExtraFacility(el.tags) : null;

        // OSM上では「amenity=hospital」が病院の建物・敷地全体ではなく、院内の郵便局
        // （簡易郵便局の窓口等）に誤ってタグ付けされているケースがあり、その場合
        // name タグが「◯◯病院内簡易郵便局」のようになる。これをそのまま病院名として
        // 採用すると、本来の病院名より郵便局の名前が優先表示されてしまうため除外する。
        const hospitalNameLooksLikePostOffice = el.tags?.name && el.tags.name.indexOf("郵便局") !== -1;
        if (el.type === "node" && el.tags?.amenity === "hospital" && !hospitalNameLooksLikePostOffice) {
          const id = "h" + el.id;
          if (!overpassHospitalFeatures.has(id)) {
            overpassHospitalFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [el.lon, el.lat] },
              properties: { name: el.tags.name || "病院" }
            });
            hospitalsChanged = true;
          }
        } else if (isWayWithGeom && el.tags?.amenity === "hospital" && !hospitalNameLooksLikePostOffice) {
          const id = "hw" + el.id;
          if (!overpassHospitalFeatures.has(id)) {
            overpassHospitalFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [wayLon, wayLat] },
              properties: { name: el.tags.name || "病院" }
            });
            hospitalsChanged = true;
          }
        } else if (el.type === "node" && el.tags?.name && (el.tags.railway === "station" || el.tags.railway === "halt")) {
          const id = "s" + el.id;
          if (!overpassStationFeatures.has(id)) {
            // タグから判定できない場合は、近くの路線の種別を借りて推定する
            const category = classifyStationCategory(el.tags, el.lon, el.lat);
            overpassStationFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [el.lon, el.lat] },
              properties: { category, name: formatStationName(el.tags.name, category) }
            });
            stationsChanged = true;
          }
        } else if (
          el.type === "way" &&
          el.tags?.name &&
          (el.tags.railway === "station" || el.tags.railway === "halt") &&
          Array.isArray(el.geometry) &&
          el.geometry.length
        ) {
          // 駅舎が範囲（way）として登録されている場合、その中心点を駅の位置とする
          const id = "sw" + el.id;
          if (!overpassStationFeatures.has(id)) {
            const lon = el.geometry.reduce((sum, pt) => sum + pt.lon, 0) / el.geometry.length;
            const lat = el.geometry.reduce((sum, pt) => sum + pt.lat, 0) / el.geometry.length;
            const category = classifyStationCategory(el.tags, lon, lat);
            overpassStationFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [lon, lat] },
              properties: { category, name: formatStationName(el.tags.name, category) }
            });
            stationsChanged = true;
          }
        } else if (
          el.type === "node" &&
          (el.tags?.name || (el.tags?.highway === "motorway_junction" && (el.tags?.["name:ja"] || el.tags?.ref))) &&
          (el.tags.highway === "traffic_signals" || el.tags.highway === "motorway_junction" || el.tags.junction === "yes")
        ) {
          const id = "i" + el.id;
          if (!overpassIntersectionFeatures.has(id)) {
            // 高速道路のIC/JCT（motorway_junction）は「interchange」、それ以外の交差点は「intersection」として分類する
            const category = el.tags.highway === "motorway_junction" ? "interchange" : "intersection";
            // 「name」タグが無い場合は「name:ja」、それも無ければ「◯番」のようにref（IC番号）から仮の名前を作る
            const label =
              el.tags.name ||
              el.tags["name:ja"] ||
              (el.tags.ref ? `${el.tags.ref}番` : "");
            overpassIntersectionFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [el.lon, el.lat] },
              properties: { category, name: label }
            });
            intersectionsChanged = true;
          }
        } else if (el.type === "node" && extraFacilityCategory) {
          const id = "f" + el.id;
          if (!overpassFacilityFeatures.has(id)) {
            overpassFacilityFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [el.lon, el.lat] },
              properties: {
                category: extraFacilityCategory,
                subcategory: classifyExtraFacilitySubcategory(el.tags),
                name: facilityName
              }
            });
            facilitiesChanged = true;
          }
        } else if (isWayWithGeom && extraFacilityCategory) {
          const id = "fw" + el.id;
          if (!overpassFacilityFeatures.has(id)) {
            overpassFacilityFeatures.set(id, {
              type: "Feature",
              id,
              geometry: { type: "Point", coordinates: [wayLon, wayLat] },
              properties: {
                category: extraFacilityCategory,
                subcategory: classifyExtraFacilitySubcategory(el.tags),
                name: facilityName
              }
            });
            facilitiesChanged = true;
          }
        }
      });

      if (hospitalsChanged && mlMap.getSource("custom_hospitals")) {
        mlMap.getSource("custom_hospitals").setData({
          type: "FeatureCollection",
          features: Array.from(overpassHospitalFeatures.values())
        });
      }
      if (railChanged && mlMap.getSource("custom_rail")) {
        mlMap.getSource("custom_rail").setData({
          type: "FeatureCollection",
          features: Array.from(overpassRailFeatures.values())
        });
      }
      if (stationsChanged && mlMap.getSource("custom_stations")) {
        mlMap.getSource("custom_stations").setData({
          type: "FeatureCollection",
          features: Array.from(overpassStationFeatures.values())
        });
      }
      if (facilitiesChanged && mlMap.getSource("custom_facilities")) {
        mlMap.getSource("custom_facilities").setData({
          type: "FeatureCollection",
          features: Array.from(overpassFacilityFeatures.values())
        });
      }
      if (intersectionsChanged || stationsChanged || hospitalsChanged || facilitiesChanged) {
        renderOverlayLabelsOnLeaflet();
      }

      // 新しいデータが増えた場合は、次回の読み込みのためにブラウザ内へ保存しておく
      if (hospitalsChanged || railChanged || intersectionsChanged || stationsChanged || facilitiesChanged) {
        saveOverpassCacheToStorage();
      }
    } catch (err) {
      console.warn("Overpass APIからのデータ取得に失敗しました:", err);
    } finally {
      overpassFetchInProgress = false;
    }
  }

  function setupOverpassOverlay(mlMap) {
    currentMlMapForLabels = mlMap;
    if (!mlMap || !mlMap.addSource || mlMap.getSource("custom_rail")) return; // 二重登録防止
    try {
    // ※ loadOverpassCacheFromStorage()で前回分のデータが既に復元されている場合は、
    // 　それを初期データとしてそのまま使う（再読み込みしても駅名等がすぐに表示される）
    mlMap.addSource("custom_rail", {
      type: "geojson",
      data: { type: "FeatureCollection", features: Array.from(overpassRailFeatures.values()) }
    });
    mlMap.addSource("custom_hospitals", {
      type: "geojson",
      data: { type: "FeatureCollection", features: Array.from(overpassHospitalFeatures.values()) }
    });
    mlMap.addSource("custom_stations", {
      type: "geojson",
      data: { type: "FeatureCollection", features: Array.from(overpassStationFeatures.values()) }
    });
    mlMap.addSource("custom_facilities", {
      type: "geojson",
      data: { type: "FeatureCollection", features: Array.from(overpassFacilityFeatures.values()) }
    });

    mlMap.addLayer({
      id: "custom_rail_line",
      type: "line",
      source: "custom_rail",
      paint: {
        "line-color": [
          "match", ["get", "category"],
          "jr", railCategoryColor("jr"),
          "shinkansen", railCategoryColor("shinkansen"),
          "private", railCategoryColor("private"),
          "subway", railCategoryColor("subway"),
          "tram", railCategoryColor("tram"),
          railCategoryColor("other")
        ],
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 14, 2, 18, 4]
      }
    });

    mlMap.addLayer({
      id: "custom_hospital_point",
      type: "circle",
      source: "custom_hospitals",
      minzoom: 11, // ズーム10以下（広域表示）では非表示にして描画負荷を抑える
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 3, 18, 9],
        "circle-color": "#d81b60",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5
      }
    });

    // ※ 病院名・駅名・主要施設名の「文字ラベル」は、他のラベルと重なった時に
    // 　優先度の低いものから間引く必要があるため、MapLibreの文字レイヤーではなく
    // 　renderOverlayLabelsOnLeaflet()でLeafletネイティブのマーカーとしてまとめて描画する
    // 　（丸い点そのものは、これまで通りMapLibre側のレイヤーで描画する）
    // （setupOverpassOverlay呼び出し時点でキャッシュ復元済みのデータがあれば、それを反映する）
    renderOverlayLabelsOnLeaflet();

    // 駅（点。名称ラベルはrenderOverlayLabelsOnLeaflet()側で描画。JR線＝藍色／私鉄＝紫色／新幹線＝青色 ほか）
    mlMap.addLayer({
      id: "custom_station_point",
      type: "circle",
      source: "custom_stations",
      minzoom: 11, // ズーム10以下（広域表示）では非表示にして描画負荷を抑える
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 3, 18, 8],
        "circle-color": [
          "match", ["get", "category"],
          "jr", railCategoryColor("jr"),
          "shinkansen", railCategoryColor("shinkansen"),
          "private", railCategoryColor("private"),
          "subway", railCategoryColor("subway"),
          "tram", railCategoryColor("tram"),
          railCategoryColor("other")
        ],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.5
      }
    });
    // 基本地図データに含まれない施設（寺院・神社・道の駅・官公庁・警察・消防・銀行・大型商業施設等）
    // ※ ラベルの色分けと統一：道の駅＝青、警察署＝黒、消防署＝赤、専門学校等＝オレンジ、大型商業施設＝黄、それ以外＝紫（点のみ。名称はLeaflet側で描画）
    ensureDotIcon(mlMap, "dot_facility", "#6A5B8F");
    ensureDotIcon(mlMap, "dot_roadstation", "#1565c0");
    ensureDotIcon(mlMap, "dot_police", "#000000");
    ensureDotIcon(mlMap, "dot_firestation", "#e53935");
    ensureDotIcon(mlMap, "dot_school", "#ef6c00");
    ensureDotIcon(mlMap, "dot_shopping", "#f9a825");
    mlMap.addLayer({
      id: "custom_facility_point",
      type: "symbol",
      source: "custom_facilities",
      minzoom: 11, // ズーム10以下（広域表示）では非表示にして描画負荷を抑える
      layout: {
        "icon-image": [
          "match", ["get", "subcategory"],
          "roadstation", "dot_roadstation",
          "police", "dot_police",
          "fire_station", "dot_firestation",
          "college", "dot_school",
          "shopping", "dot_shopping",
          "dot_facility"
        ],
        "icon-size": 0.9,
        "icon-allow-overlap": true
      }
    });

    fetchOverpassOverlay(mlMap);
    let overpassTimer = null;
    mlMap.on("moveend", () => {
      clearTimeout(overpassTimer);
      overpassTimer = setTimeout(() => fetchOverpassOverlay(mlMap), 1400);
    });
    // ズームだけ変化した場合も、各種名称ラベルの表示・間引きを再計算する
    // ※ ピンチ操作等で短時間に連続してzoomend・idleが発生すると、その都度
    // 　重い再描画が走ってしまうため、タイマーを共有し少し待ってから1回だけ行う
    if (leafletMap && !leafletMap._overlayLabelZoomBound) {
      leafletMap._overlayLabelZoomBound = true;
      leafletMap.on("zoomend", () => scheduleOverlayLabelRender(200));
    }
    // 美術館・博物館・動物園・学校・大学は基本地図データ（タイル）側から取得しているため、
    // パン操作等で新しいタイルが読み込まれた後にも再計算する（読み込み安定後に1回だけ。
    // 　zoomendと連続発生した場合は上と同じタイマーにまとめられ、2回描画されるのを防ぐ）
    mlMap.on("idle", () => scheduleOverlayLabelRender(400));
    } catch (err) {
      // ここで例外が起きるとレイヤーが一切追加されない（＝駅や鉄道まで含めて全部非表示になる）ため、
      // コンソールに詳細を出しておく
      console.error("setupOverpassOverlay failed:", err);
    }
  }

  // 地図の読み込みに失敗したときに、原因を画面上に表示して再読み込みできるようにする
  // （ユーザーがスクリーンショットで状況を伝えやすくするための診断表示）
  function showMapDiagnostic(message) {
    const box = $("mapDiagnostic");
    const text = $("mapDiagnosticText");
    if (text) text.textContent = message;
    box?.classList.remove("hidden");
  }
  function hideMapDiagnostic() {
    $("mapDiagnostic")?.classList.add("hidden");
  }
  // ラスタタイル（航空写真・簡易OSM地図）自体の読み込みにも失敗している場合を検知する
  function watchRasterTileErrors(layer) {
    if (!layer || typeof layer.on !== "function") return;
    let tileErrorCount = 0;
    layer.on("tileerror", () => {
      tileErrorCount++;
      if (tileErrorCount >= 6 && currentTileLayer === layer) {
        showMapDiagnostic(
          "地図タイルの読み込みに失敗しています。通信状況をご確認のうえ、下のボタンで再読み込みしてみてください。"
        );
      }
    });
    layer.on("tileload", () => {
      if (currentTileLayer === layer) hideMapDiagnostic();
    });
  }

  $("mapDiagnosticRetry")?.addEventListener("click", () => {
    hideMapDiagnostic();
    if (leafletMap && currentTileLayer) {
      leafletMap.removeLayer(currentTileLayer);
      currentTileLayer = null;
    }
    applyMapStyle(currentMapStyle);
  });

  function applyProtomapsFlavor(flavor) {
    const apiKey = window.ONSEN_PROTOMAPS_CONFIG?.apiKey;
    if (!apiKey || !window.L?.maplibreGL) return null;
    // MapLibre GL（ベクター描画）をLeafletのレイヤーとして重ねることで、
    // 駅・公園・ランドマークなどのPOIラベルを含む本格的なスタイルを表示する
    const glLayer = L.maplibreGL({
      style: `https://api.protomaps.com/styles/v5/${flavor}/ja.json?key=${apiKey}`
    }).addTo(leafletMap);

    const applyCustomizations = (mlMap) => {
      customizeRoadShields(mlMap);
      customizeRoadColors(mlMap);
      // ※ setupOverpassOverlay（駅・病院・鉄道・交差点）を先に追加し、
      // 　customizeMajorPoiLabels（学校・公園・空港・港等）を最後に追加することで、
      // 　主要施設ラベルが道路・鉄道の色より上に重なって表示されるようにしている
      setupOverpassOverlay(mlMap);
      customizeMajorPoiLabels(mlMap);
    };

    const mlMap = glLayer.getMaplibreMap?.();
    if (mlMap) {
      let protomapsLoaded = false;
      let protomapsFailed = false;
      let protomapsFailReason = "";
      let errorCountAfterLoad = 0;

      const fallbackToOsm = (reason, detail) => {
        if (currentTileLayer !== glLayer) return; // 既に切り替え済み、または別の地図に変更済み
        console.warn(reason, detail || "");
        leafletMap.removeLayer(glLayer);
        currentTileLayer = L.tileLayer(TILE_LAYER_CONFIGS.osm.url, TILE_LAYER_CONFIGS.osm.options).addTo(leafletMap);
        watchRasterTileErrors(currentTileLayer);
        showMapDiagnostic(
          `地図（駅名・道路の色つき表示）の読み込みに失敗したため、簡易地図に切り替えました。${detail ? `（詳細: ${String(detail).slice(0, 80)}）` : ""}`
        );
      };

      // ※ コンテナのサイズが確定する前にWebGLキャンバスが作られると、
      // 　データ自体は正常に読み込めていても画面には何も描画されない（真っ白のまま）ことがあるため、
      // 　読み込み完了後に強制的にリサイズ・再描画させて保険をかける
      const forceRepaint = () => {
        try {
          mlMap.resize();
          mlMap.triggerRepaint?.();
        } catch (err) {
          console.warn("地図の再描画（resize）に失敗しました:", err);
        }
      };

      mlMap.on("load", () => {
        protomapsLoaded = true;
        hideMapDiagnostic();
        applyCustomizations(mlMap);
        forceRepaint();
        setTimeout(forceRepaint, 300);
        setTimeout(forceRepaint, 1200);
      });
      // スタイルが既に読み込み済みの場合（キャッシュ等）にも適用されるよう保険をかける
      if (mlMap.isStyleLoaded && mlMap.isStyleLoaded()) {
        protomapsLoaded = true;
        applyCustomizations(mlMap);
        forceRepaint();
        setTimeout(forceRepaint, 300);
      }

      // Protomaps側でエラー（利用上限超過・通信エラー等）が起きた場合の処理
      mlMap.on("error", (e) => {
        const detail = e?.error?.message || e?.error || e;
        console.warn("Protomaps地図の読み込みでエラーが発生しました:", detail);
        if (!protomapsLoaded) {
          protomapsFailed = true;
          protomapsFailReason = detail;
          return;
        }
        // 最初の読み込みは成功しても、ズームインした際にタイル取得エラーが続く場合も自動で切り替える
        errorCountAfterLoad++;
        if (errorCountAfterLoad >= 8) {
          fallbackToOsm("Protomaps地図で多数のタイル読み込みエラーが発生したため、通常のOSM地図に自動的に切り替えます。", detail);
        }
      });

      // 一定時間たっても読み込みが完了しない・エラーが出た場合は、
      // 地図が真っ白のままにならないよう自動的に通常のOSM地図に切り替える
      setTimeout(() => {
        if (protomapsFailed || !protomapsLoaded) {
          fallbackToOsm(
            "Protomaps地図の読み込みに失敗したため、通常のOSM地図に自動的に切り替えます。",
            protomapsFailReason || (protomapsFailed ? "読み込みエラー" : "タイムアウト（7秒以内に読み込み完了しなかった）")
          );
        }
      }, 7000);
    }

    return glLayer;
  }

  function applyMapStyle(style) {
    if (!leafletMap) return;

    hideMapDiagnostic();

    if (currentTileLayer) {
      leafletMap.removeLayer(currentTileLayer);
      currentTileLayer = null;
    }

    if (style === "dark") {
      currentTileLayer = applyProtomapsFlavor("dark");
      if (!currentTileLayer) {
        // APIキー未設定の場合は通常マップにフォールバック
        style = "osm";
      }
    } else if (style === "osm") {
      currentTileLayer = applyProtomapsFlavor("light");
    }

    if (!currentTileLayer) {
      // Protomaps未設定時や航空写真スタイルは従来のラスタタイルを使用
      const config = TILE_LAYER_CONFIGS[style] || TILE_LAYER_CONFIGS.aerial;
      currentTileLayer = L.tileLayer(config.url, config.options).addTo(leafletMap);
      watchRasterTileErrors(currentTileLayer);
    }

    currentMapStyle = style;

    const toggleButton = $("mapStyleToggleButton");
    if (toggleButton) {
      const hasProtomaps = !!window.ONSEN_PROTOMAPS_CONFIG?.apiKey;
      const labels = {
        osm: "🗺 航空写真に変更",
        aerial: hasProtomaps ? "🌙 ダークマップに変更" : "🗺 通常マップに変更",
        dark: "🗺 通常マップに変更"
      };
      toggleButton.textContent = labels[style] || labels.osm;
    }
  }

  function initMap() {
    if (leafletMap || !window.L || !$("mapContainer")) return;

    leafletMap = L.map("mapContainer", { zoomControl: false }).setView([36.5, 138.0], 5);
    L.control.zoom({ position: "bottomright" }).addTo(leafletMap);

    const mapboxToken = window.ONSEN_MAPBOX_CONFIG?.accessToken;

    if (mapboxToken) {
      L.tileLayer(
        `https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/{z}/{x}/{y}?access_token=${mapboxToken}`,
        {
          maxZoom: 22,
          tileSize: 512,
          zoomOffset: -1,
          attribution:
            '&copy; <a href="https://www.mapbox.com/about/maps/" target="_blank" rel="noopener">Mapbox</a> ' +
            '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
        }
      ).addTo(leafletMap);
      $("mapStyleToggleButton")?.classList.add("hidden");
    } else {
      applyMapStyle("osm");
    }

    leafletMarkerGroup = L.layerGroup().addTo(leafletMap);
    leafletMap.on("zoomend", () => {
      renderMapMarkers(lastMapItems);
    });
    leafletMap.on("moveend zoomend", () => {
      if (mapFullscreenActive) renderMapCardCarousel();
    });
    renderMapLegend();
  }

  // ------------------------------------------------------------------
  // 地図拡大表示＋下部カードカルーセル
  // ------------------------------------------------------------------
  let mapFullscreenActive = false;
  let mapCarouselSortMode = "bounds"; // "bounds"＝現在表示中の範囲の施設／"distance"＝現在地から近い順
  let mapFullscreenScrollY = 0;

  // 全画面マップ表示中、裏側のホーム画面がスクロールに誤反応しないよう、
  // 背後のビューを完全に非表示にしつつbody自体もスクロール不可にロックする
  function lockBackgroundForMapFullscreen() {
    mapFullscreenScrollY = window.scrollY || window.pageYOffset || 0;
    $("heroSection")?.classList.add("hidden");
    $("listView")?.classList.add("hidden");
    // 全画面表示中はヘッダーも非表示にして、地図をできるだけ大きく表示する
    $("siteHeader")?.classList.add("hidden");
    document.body.style.position = "fixed";
    document.body.style.top = `-${mapFullscreenScrollY}px`;
    document.body.style.left = "0";
    document.body.style.right = "0";
    document.body.style.width = "100%";
  }

  function unlockBackgroundForMapFullscreen() {
    document.body.style.position = "";
    document.body.style.top = "";
    document.body.style.left = "";
    document.body.style.right = "";
    document.body.style.width = "";
    $("heroSection")?.classList.remove("hidden");
    $("listView")?.classList.remove("hidden");
    $("siteHeader")?.classList.remove("hidden");
    window.scrollTo(0, mapFullscreenScrollY);
  }

  function getVisibleMapItems() {
    if (!leafletMap) return [];
    const bounds = leafletMap.getBounds();
    return (Array.isArray(lastMapItems) ? lastMapItems : []).filter((item) =>
      bounds.contains([Number(item.lat), Number(item.lng)])
    );
  }

  function renderMapCardCarousel() {
    const carousel = $("mapCardCarousel");
    if (!carousel) return;

    let items = getVisibleMapItems();

    if (mapCarouselSortMode === "distance" && window.__userLocation) {
      const { lat: uLat, lng: uLng } = window.__userLocation;
      items = [...items].sort(
        (a, b) =>
          distanceKm(uLat, uLng, Number(a.lat), Number(a.lng)) -
          distanceKm(uLat, uLng, Number(b.lat), Number(b.lng))
      );
    }

    carousel.innerHTML = items.length
      ? items.map((item) => renderAreaFacilityCard(item, "", "温泉詳細を見る")).join("")
      : `<p class="map-card-carousel-empty">この範囲に表示できる施設がありません。地図を動かしてみてください。</p>`;

    carousel.querySelectorAll(".area-facility-detail-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        location.hash = `#detail-${btn.dataset.id}`;
      });
    });
  }

  // 全画面表示中はヘッダーを非表示にする（地図をできるだけ大きく表示するため）ので、
  // 上側のすき間は常に0にし、下側だけ広告バナーの高さに合わせて調整する
  function updateMapFullscreenOffsets() {
    if (!mapFullscreenActive) return;
    const adBanner = $("adBannerWrap");
    const adVisible = document.body.classList.contains("ad-banner-visible") && adBanner && !adBanner.classList.contains("hidden");
    const adH = adVisible ? adBanner.getBoundingClientRect().height : 0;
    document.documentElement.style.setProperty("--map-fs-top", "0px");
    document.documentElement.style.setProperty("--map-fs-bottom", `${adH}px`);
    leafletMap?.invalidateSize();
    resizeMapLibreCanvas();
  }

  // コンテナのサイズが変わったタイミングで、MapLibreのWebGLキャンバスにも
  // 明示的にリサイズをかける（真っ白のまま描画が更新されない不具合の対策）
  function resizeMapLibreCanvas() {
    if (currentTileLayer && typeof currentTileLayer.getMaplibreMap === "function") {
      const mlMap = currentTileLayer.getMaplibreMap();
      try {
        mlMap?.resize();
        mlMap?.triggerRepaint?.();
      } catch (err) {
        console.warn("地図の再描画（resize）に失敗しました:", err);
      }
    }
  }
  window.addEventListener("resize", () => {
    if (mapFullscreenActive) updateMapFullscreenOffsets();
  });
  // 広告を閉じた時に地図サイズを自動調整する
  $("adBannerClose")?.addEventListener("click", () => {
    setTimeout(updateMapFullscreenOffsets, 0);
  });

  // iPhoneでアプリを切り替えたり画面をロックしたりして戻ってきたときに、
  // 地図の描画（タイル・駅名・道路の色など）が固まって消えたままになることがあるため、
  // 画面に戻ってきたタイミングで地図を強制的に再描画させる
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !leafletMap) return;
    setTimeout(() => {
      leafletMap.invalidateSize();
      resizeMapLibreCanvas();
    }, 300);
  });

  function setMapFullscreen(active) {
    mapFullscreenActive = active;
    $("mapSection")?.classList.toggle("map-fullscreen", active);
    document.body.classList.toggle("map-fullscreen-active", active);
    $("mapCardCarousel")?.classList.toggle("hidden", !active);

    // 背後のホーム画面を完全に切り離して、スクロール時の誤反応を防ぐ
    if (active) {
      lockBackgroundForMapFullscreen();
    } else {
      unlockBackgroundForMapFullscreen();
    }

    const btn = $("mapExpandButton");
    if (btn) btn.textContent = active ? "✕ 地図を閉じる" : "🗺 地図を拡大して探す";

    // 全画面表示中は「現在地を表示」「マップ切り替え」「地図を閉じる」を横一列に並べる
    const toolbar = document.querySelector("#mapSection .map-toolbar");
    const titleRow = document.querySelector("#mapSection .title");
    if (btn && toolbar && titleRow) {
      if (active) toolbar.appendChild(btn);
      else titleRow.appendChild(btn);
    }

    if (active) {
      mapCarouselSortMode = "bounds";
      updateMapFullscreenOffsets();
      setTimeout(() => {
        leafletMap?.invalidateSize();
        resizeMapLibreCanvas();
        renderMapCardCarousel();
      }, 50);
      setTimeout(() => {
        leafletMap?.invalidateSize();
        resizeMapLibreCanvas();
      }, 350);
    } else {
      document.documentElement.style.setProperty("--map-fs-top", "0px");
      document.documentElement.style.setProperty("--map-fs-bottom", "0px");
    }
  }

  function renderMapLegend() {
    const legend = $("mapLegend");
    if (!legend) return;
    legend.innerHTML = Object.entries(BUSINESS_TYPE_STYLES)
      .map(
        ([type, style]) => `
          <span class="map-legend-item">
            <span class="map-legend-dot" style="background:${style.bg}${style.border ? `;border:${style.border}` : ""}">${style.emoji}</span>
            ${escapeHtml(businessTypeDisplayLabel(type))}
          </span>
        `
      )
      .join("");
  }

  // ---------------------------------------------------------
  // Googleマップのリンクから緯度経度を抽出
  // ---------------------------------------------------------

  // ---------------------------------------------------------
  // 現在地・距離計算
  // ---------------------------------------------------------

  function distanceKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLng = ((lng2 - lng1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  window.__userLocation = null;
  let currentLocationMarker = null;
  // 位置情報を共有している場合、最初の地図は広域ではなく現在地まわりにする
  let mapCenteredOnUser = false;
  let mapTouchedByUser = false;
  document.addEventListener("pointerdown", (e) => { if (e.target.closest && e.target.closest("#mapContainer")) mapTouchedByUser = true; }, true);
  function centerMapOnUserOnce() {
    if (mapCenteredOnUser || mapTouchedByUser || !leafletMap || !window.__userLocation) return false;
    mapCenteredOnUser = true;
    leafletMap.setView([window.__userLocation.lat, window.__userLocation.lng], 13);
    return true;
  }

  function requestUserLocation({ recenter = false } = {}) {
    if (!navigator.geolocation) return;

    navigator.geolocation.getCurrentPosition(
      (position) => {
        window.__userLocation = {
          lat: position.coords.latitude,
          lng: position.coords.longitude
        };

        renderCardsWithData(window.__onsenData);

        if (mapFullscreenActive) {
          mapCarouselSortMode = "distance";
          renderMapCardCarousel();
        }

        if (leafletMap && window.L) {
          if (currentLocationMarker) {
            currentLocationMarker.remove();
          }
          // 現在地：📍のみ（ふちはピンク）
          currentLocationMarker = L.marker(
            [window.__userLocation.lat, window.__userLocation.lng],
            {
              icon: L.divIcon({ className: "me-marker-wrap", html: '<div class="me-pin">📍</div>', iconSize: [36, 40], iconAnchor: [18, 36], popupAnchor: [0, -34] }),
              zIndexOffset: 1000
            }
          )
            .bindPopup("📍 現在地")
            .addTo(leafletMap);

          if (recenter) {
            mapCenteredOnUser = true;
            leafletMap.setView([window.__userLocation.lat, window.__userLocation.lng], 13);
          } else {
            centerMapOnUserOnce();
          }
        }
      },
      (error) => {
        console.error("現在地の取得に失敗:", error);
        if (recenter) {
          const reasons = {
            1: "位置情報の利用が許可されていません。",
            2: "現在地を特定できませんでした（電波状況やGPSの問題の可能性があります）。",
            3: "位置情報の取得がタイムアウトしました。電波の良い場所でもう一度お試しください。"
          };
          alert(
            "現在地を取得できませんでした。\n\n" +
            (reasons[error.code] || `詳細：${error.message || "不明なエラー"}`)
          );
        }
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  }

  function extractLatLngFromGoogleMapsUrl(url) {
    if (!url) return null;

    // ピンそのものの正確な座標（!3d緯度!4d経度）を最優先
    let match = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
    if (match) return { lat: match[1], lng: match[2] };

    // 表示中心の座標（/@緯度,経度,ズーム/）
    match = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (match) return { lat: match[1], lng: match[2] };

    // クエリパラメータ形式（?q=緯度,経度 / &ll=緯度,経度）
    match = url.match(/[?&](?:q|ll)=(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (match) return { lat: match[1], lng: match[2] };

    return null;
  }

  // 利用条件・営業状況に応じたマップピンの縁どり色
  function mapPinOutlineColors(item) {
    const colors = [];
    if (!item) return colors;
    if (item.is_closed) colors.push("#1a1a1a");
    else if (item.is_temp_closed) colors.push("#d64545");
    const u = Array.isArray(item.usage) ? item.usage : [];
    if (u.includes("会員制")) colors.push("#e8c300");
    if (u.includes("宿泊者のみ")) colors.push("#7c5cbf");
    if (u.includes("男性専用")) colors.push("#3b6fd6");
    if (u.includes("女性専用")) colors.push("#e0629c");
    if (u.includes("要予約")) colors.push("#e0761f");
    if (u.includes("要確認")) colors.push("#17a2a2");
    return colors;
  }

  function buildMapPinIcon(businessType, name, highlighted = false, item = null) {
    const style = BUSINESS_TYPE_STYLES[businessType] || {
      emoji: "📍",
      bg: "#8a968f"
    };

    const html = `
      <div class="map-pin${highlighted ? " map-pin-highlighted" : ""}">
        <div class="map-pin-head" style="background:${style.bg}${(() => { const oc = mapPinOutlineColors(item); return oc.length ? `;box-shadow:${oc.map((c, i) => `0 0 0 ${3 * (i + 1)}px ${c}`).join(",")},0 2px 6px rgba(0,0,0,.35)` : ""; })()}">${style.emoji}</div>
        <div class="map-pin-tip" style="border-top-color:${style.bg}"></div>
      </div>
    `;

    return L.divIcon({
      html,
      className: "map-pin-wrapper",
      iconSize: [34, 46],
      iconAnchor: [17, 46],
      popupAnchor: [0, -44]
    });
  }

  function showFacilityOnMap(id) {
    if (!id) return;
    highlightedFacilityId = id;

    const data = window.__onsenData || getLocalData();
    renderCardsWithData(data);

    $("mapSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function renderMapMarkers(items) {
    if (!leafletMap || !leafletMarkerGroup) return null;

    leafletMarkerGroup.clearLayers();

    // 表示中の施設のうち、登録済みの「温泉地」に属するものをグループ化する
    const itemById = {};
    items.forEach((item) => {
      itemById[item.id] = item;
    });

    const facilityToArea = {};
    onsenAreasForMap.forEach((area) => {
      (area.facility_ids || []).forEach((id) => {
        if (itemById[id] && !facilityToArea[id]) {
          facilityToArea[id] = area;
        }
      });
    });

    const areaGroupsById = {};
    const individualItems = [];
    items.forEach((item) => {
      const area = facilityToArea[item.id];
      if (!area) {
        individualItems.push(item);
        return;
      }
      if (!areaGroupsById[area.id]) {
        areaGroupsById[area.id] = { area, items: [] };
      }
      areaGroupsById[area.id].items.push(item);
    });

    const currentZoom = leafletMap.getZoom();
    const isWideView = currentZoom < AREA_CLUSTER_ZOOM_THRESHOLD;

    let highlightedMarker = null;

    function addIndividualPin(item) {
      const isHighlighted = String(item.id) === String(highlightedFacilityId);
      const marker = L.marker([Number(item.lat), Number(item.lng)], {
        icon: buildMapPinIcon(item.business_type, item.name || "名称未設定", isHighlighted, item),
        zIndexOffset: isHighlighted ? 1000 : 0
      });

      const name = escapeHtml(item.name || "名称未設定");
      const place = escapeHtml([item.prefecture, item.area].filter(Boolean).join(" "));
      const status = getOpenStatus(item);
      const mapsUrl = item.google_maps_url
        ? item.google_maps_url
        : `https://www.google.com/maps?q=${item.lat},${item.lng}`;

      marker.bindPopup(
        `<div class="map-popup">
          <b>${name}</b>
          ${place ? `<p class="map-popup-place">📍 ${place}</p>` : ""}
          ${status ? `<span class="status-badge ${status.className}">${escapeHtml(status.label)}</span>` : ""}
          <div class="map-popup-links">
            <a href="#detail-${encodeURIComponent(item.id)}">施設詳細を見る</a>
            <a href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener">Googleマップで見る</a>
          </div>
        </div>`
      );
      marker.addTo(leafletMarkerGroup);

      if (isHighlighted) highlightedMarker = marker;
    }

    individualItems.forEach(addIndividualPin);

    Object.values(areaGroupsById).forEach(({ area, items: groupItems }) => {
      const isHighlighted = groupItems.some((it) => String(it.id) === String(highlightedFacilityId));

      // 拡大表示中、またはハイライト中の施設を含む場合は個別ピンで表示
      if (!isWideView || isHighlighted) {
        groupItems.forEach(addIndividualPin);
        return;
      }

      // 広域表示：施設全体を囲む円＋件数＋温泉地名のラベルで表示
      const lat = groupItems.reduce((sum, it) => sum + Number(it.lat), 0) / groupItems.length;
      const lng = groupItems.reduce((sum, it) => sum + Number(it.lng), 0) / groupItems.length;
      const maxDistKm = Math.max(
        ...groupItems.map((it) => distanceKm(lat, lng, Number(it.lat), Number(it.lng))),
        0.1
      );
      const radiusMeters = Math.max(maxDistKm * 1000 * 1.3, 400);

      const circle = L.circle([lat, lng], {
        radius: radiusMeters,
        color: "#e0392b",
        weight: 2,
        fillColor: "#e0392b",
        fillOpacity: 0.22
      });

      const popupId = `cluster-zoom-${area.id}`;
      circle.bindPopup(
        `<div class="map-popup">
          <b>♨️ ${escapeHtml(area.name)}</b>
          <p class="map-popup-place">${groupItems.length}件の施設があります</p>
          <button type="button" class="map-cluster-zoom-btn" id="${popupId}">さらに拡大する</button>
        </div>`
      );
      circle.on("popupopen", () => {
        $(popupId)?.addEventListener("click", () => {
          const bounds = L.latLngBounds(groupItems.map((it) => [Number(it.lat), Number(it.lng)]));
          leafletMap.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
        });
      });
      circle.addTo(leafletMarkerGroup);

      const countMarker = L.marker([lat, lng], {
        icon: L.divIcon({
          html: `<div class="map-cluster-count">${groupItems.length}</div>`,
          className: "map-cluster-count-wrapper",
          iconSize: [0, 0],
          iconAnchor: [0, 0]
        }),
        interactive: false
      });
      countMarker.addTo(leafletMarkerGroup);
    });

    return highlightedMarker;
  }

  function updateMap(list) {
    if (!window.L || !$("mapContainer")) return;
    if (!leafletMap) initMap();
    if (!leafletMap || !leafletMarkerGroup) return;

    const items = (Array.isArray(list) ? list : []).filter(
      (item) => item.lat != null && item.lng != null && !Number.isNaN(Number(item.lat)) && !Number.isNaN(Number(item.lng))
    );
    lastMapItems = items;

    const mapCount = $("mapCount");
    if (mapCount) {
      mapCount.textContent = items.length ? `${items.length}件表示中` : "";
    }

    const highlightedMarker = renderMapMarkers(items);

    if (highlightedMarker) {
      leafletMap.setView(highlightedMarker.getLatLng(), 15);
      setTimeout(() => highlightedMarker.openPopup(), 300);
    } else if (items.length) {
      if (!centerMapOnUserOnce()) {
        const bounds = L.latLngBounds(items.map((item) => [Number(item.lat), Number(item.lng)]));
        leafletMap.fitBounds(bounds, { padding: [30, 30], maxZoom: 12 });
      }
    } else {
      leafletMap.setView([36.5, 138.0], 5);
    }

    // 地図の表示エリアが確定してからサイズを再計算する
    setTimeout(() => leafletMap.invalidateSize(), 0);
  }

  const originalRenderCards = renderCards;

  window.__onsenData = [];

  function updateFacilityCount(list) {
    const el = $("facilityCount");
    if (!el) return;
    el.textContent = Array.isArray(list) ? String(list.length) : "0";
  }

  function renderCardsWithData(list) {
    window.__onsenData = Array.isArray(list) ? list : [];
    originalRenderCards(window.__onsenData);
    updateMap(getFilteredSortedList(window.__onsenData));
    updateFacilityCount(window.__onsenData);
  }

  // ---------------------------------------------------------
  // 起動
  // ---------------------------------------------------------

  async function checkSitePublic() {
    if (!supabaseClient) return true;

    try {
      const { data, error } = await supabaseClient
        .from("site_settings")
        .select("is_public, maintenance_message")
        .eq("id", 1)
        .single();

      if (error) return true; // テーブル未設定などの場合は通常表示を優先
      if (data && data.is_public === false) {
        const main = document.querySelector("main");
        const hero = $("heroSection");
        if (main) {
          main.innerHTML = `
            <div class="site-offline">
              <p>🚧 現在サイトは非公開になっています。</p>
              ${data.maintenance_message ? `<p>${escapeHtml(data.maintenance_message)}</p>` : ""}
            </div>
          `;
        }
        hero?.classList.add("hidden");
        return false;
      }
      return true;
    } catch (error) {
      console.error(error);
      return true;
    }
  }

  const APP_STATE_KEY = "onsenAppState";

  function saveAppState() {
    try {
      const state = {
        search: value("search"),
        sortMode: $("sortModeSelect")?.value || "distance",
        facetFilters: window.__activeFacetFilters || null
      };
      localStorage.setItem(APP_STATE_KEY, JSON.stringify(state));
    } catch (error) {
      console.error("状態の保存に失敗:", error);
    }
  }

  function restoreAppState() {
    try {
      const raw = localStorage.getItem(APP_STATE_KEY);
      if (!raw) return;
      const state = JSON.parse(raw);

      if (state.search && $("search")) {
        $("search").value = state.search;
      }
      if (state.sortMode && $("sortModeSelect")) {
        $("sortModeSelect").value = state.sortMode;
      }
      if (state.facetFilters) {
        window.__activeFacetFilters = state.facetFilters;
      }
    } catch (error) {
      console.error("状態の復元に失敗:", error);
    }
  }

  // iOSでキーボード表示時にposition:fixedのモーダルがずれるのを防ぐため、
  // 見えている範囲（ビジュアルビューポート）に高さ・位置を追従させる
  function syncViewportSizeVars() {
    const vv = window.visualViewport;
    let height = vv ? vv.height : window.innerHeight;
    let top = vv ? vv.offsetTop : 0;
    // Googleマップなど他アプリから戻った直後は値が古い・異常になることがあるため、おかしい値は使わない
    if (!(height >= 200) || (window.innerHeight && height < window.innerHeight * 0.4)) height = window.innerHeight || height;
    if (!(top >= 0) || top > 600) top = 0;
    // 入力欄にカーソルがない（＝キーボードが出ていない）ときは、画面いっぱいの値に戻す。
    // iOSでは、何度も入力するうちにキーボードを閉じた後の通知が来ず、小さいままの値が残って編集画面が途中で切れることがあるため
    const ae = document.activeElement;
    const typing = !!ae && (ae.tagName === "TEXTAREA" || ae.tagName === "SELECT" || (ae.tagName === "INPUT" && !["checkbox", "radio", "button", "submit", "hidden", "range", "file"].includes(ae.type)));
    if (!typing && window.innerHeight) { height = window.innerHeight; top = 0; }
    document.documentElement.style.setProperty("--app-vv-height", `${height}px`);
    document.documentElement.style.setProperty("--app-vv-top", `${top}px`);
  }
  syncViewportSizeVars();
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncViewportSizeVars);
    window.visualViewport.addEventListener("scroll", syncViewportSizeVars);
  } else {
    window.addEventListener("resize", syncViewportSizeVars);
  }
  // 他のアプリ（Googleマップ等）から戻ってきたとき・画面を回転したときにも測り直す
  const resyncViewportSoon = () => { syncViewportSizeVars(); setTimeout(syncViewportSizeVars, 300); setTimeout(syncViewportSizeVars, 1000); };
  window.addEventListener("pageshow", resyncViewportSoon);
  window.addEventListener("focus", resyncViewportSoon);
  window.addEventListener("orientationchange", resyncViewportSoon);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") resyncViewportSoon(); });
  // 入力欄から離れたとき（キーボードを閉じたとき）にも測り直す
  document.addEventListener("focusout", () => { setTimeout(syncViewportSizeVars, 50); setTimeout(syncViewportSizeVars, 350); setTimeout(syncViewportSizeVars, 900); });
  document.addEventListener("focusin", () => { setTimeout(syncViewportSizeVars, 350); });
  // 画面（モーダル）を開いている間は、念のため定期的に測り直す
  setInterval(() => { if (document.body.classList.contains("modal-open")) syncViewportSizeVars(); }, 1200);

  async function start() {
    setupEvents();
    restoreAppState();

    const isPublic = await checkSitePublic();
    if (!isPublic) return;

    // 既存の関数から使えるようにする
    window.onsenApp = {
      loadAll,
      saveOnsen,
      getLocalData,
      collectFormData
    };

    // renderCardsを差し替え
    window.__renderOnsenCards = renderCardsWithData;

    // loadAll内部からは元renderCardsを使うため、
    // ここではデータを取得して直接描画する
    try {
      setStatus("温泉一覧を読み込んでいます…");

      let data = [];

      if (supabaseClient) {
        try {
          data = await loadSupabaseData();
        } catch (error) {
          console.error(error);
        }
      }

      if (!data.length) {
        data = getLocalData();
      }

      window.__onsenData = data;
      originalRenderCards(data);
      updateMigrateBanner();
      updateMap(getFilteredSortedList(data));
      updateFacilityCount(data);

      if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
        setStatus(
          data.length
            ? `この端末の保存データ${data.length}件を表示中（Supabase未設定）`
            : "Supabase未設定です。端末保存で登録できます。",
          data.length ? "ok" : ""
        );
      }
    } catch (error) {
      console.error(error);

      const localData = getLocalData();
      window.__onsenData = localData;
      originalRenderCards(localData);
      updateMigrateBanner();
      updateMap(getFilteredSortedList(localData));
      updateFacilityCount(localData);

      setStatus(
        `一覧の読込に失敗しました：${error.message || "不明なエラー"}`,
        "error"
      );
    }

    // URLに #detail-xxx が含まれていれば詳細画面から開始
    route();

    // 現在地が取れれば、一覧を近い順に並び替える
    requestUserLocation();
  }

  // DOMContentLoaded後に開始
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

// 編集画面：休止時間の枠も黄色にする
(function () {
  const mark = () => document.querySelectorAll("fieldset > legend").forEach((lg) => { if (/休止時間/.test(lg.textContent)) lg.parentElement.classList.add("pause-fs"); });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mark); else mark();
})();
