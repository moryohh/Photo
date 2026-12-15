/*
 * منطق النسخة التجريبية
 * آلة حالات المعلّم: idle → teaching ⇄ listening → answering → teaching
 * المقاطعة (barge-in): إيقاف فوري للصوت + حفظ مؤشر الخطوة + إجابة جانبية + عودة.
 */
(function () {
  "use strict";

  var lesson = window.LESSON;
  var knowledge = window.KNOWLEDGE || [];

  var els = {
    board: document.getElementById("board"),
    content: document.getElementById("boardContent"),
    detour: document.getElementById("detour"),
    pointer: document.getElementById("pointer"),
    narration: document.getElementById("narration"),
    state: document.getElementById("stateLabel"),
    beat: document.getElementById("beatLabel"),
    progress: document.getElementById("progressBar"),
    play: document.getElementById("playBtn"),
    prev: document.getElementById("prevBtn"),
    next: document.getElementById("nextBtn"),
    restart: document.getElementById("restartBtn"),
    barge: document.getElementById("bargeBtn"),
    resume: document.getElementById("resumeBtn"),
    askForm: document.getElementById("askForm"),
    question: document.getElementById("question"),
    contextChip: document.getElementById("contextChip"),
  };

  var state = "idle"; // idle | teaching | paused | listening | answering
  var beatIndex = -1;
  var shown = {}; // معرّفات العناصر الظاهرة على السبورة
  var contextElement = null; // العنصر الذي ضغطه الطالب للسؤال عنه
  var speechTimer = null;
  var recognition = null;

  /* ---------- الصوت: نطق عربي من المتصفح مع بديل زمني ---------- */
  function arabicVoice() {
    if (!("speechSynthesis" in window)) return null;
    var voices = window.speechSynthesis.getVoices();
    return (
      voices.find(function (v) { return /^ar/i.test(v.lang); }) || null
    );
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = arabicVoice;
  }

  function stopSpeaking() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    if (speechTimer) { clearTimeout(speechTimer); speechTimer = null; }
  }

  function speak(text, onDone) {
    stopSpeaking();
    var finished = false;
    function done() {
      if (finished) return;
      finished = true;
      if (speechTimer) { clearTimeout(speechTimer); speechTimer = null; }
      if (onDone) onDone();
    }
    if ("speechSynthesis" in window) {
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "ar-SA";
      var v = arabicVoice();
      if (v) u.voice = v;
      u.rate = 0.95;
      u.onend = done;
      u.onerror = done;
      window.speechSynthesis.speak(u);
      // شبكة أمان: بعض المتصفحات لا تطلق onend دائماً
      speechTimer = setTimeout(done, Math.max(4000, text.length * 110));
    } else {
      speechTimer = setTimeout(done, Math.max(3000, text.length * 70));
    }
  }

  /* ---------- رسم عناصر السبورة ---------- */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function elementHTML(item) {
    var inner = "";
    if (item.type === "title") {
      inner = "<h2>" + esc(item.text) + "</h2>";
    } else if (item.type === "note") {
      inner = "<p>" + esc(item.text) + "</p>";
    } else if (item.type === "card") {
      inner = "<h3>" + esc(item.title) + "</h3><p>" + esc(item.text) + "</p>";
    } else if (item.type === "cards") {
      inner = item.items.map(function (c) {
        return '<div class="mini-card"><h3>' + esc(c.title) + "</h3><p>" + esc(c.text) + "</p></div>";
      }).join("");
    } else if (item.type === "flow") {
      inner = "<h3>" + esc(item.label) + '</h3><div class="flow">' +
        item.nodes.map(function (n, i) {
          return (i ? '<span class="arrow" aria-hidden="true">←</span>' : "") +
            '<span class="node"><strong>' + esc(n.text) + "</strong><small>" + esc(n.sub || "") + "</small></span>";
        }).join("") + "</div>";
    } else if (item.type === "table") {
      inner = "<h3>" + esc(item.label) + '</h3><div class="table-scroll"><table><thead><tr>' +
        item.head.map(function (h) { return "<th>" + esc(h) + "</th>"; }).join("") +
        "</tr></thead><tbody>" +
        item.rows.map(function (r) {
          return "<tr>" + r.map(function (c) { return "<td>" + esc(c) + "</td>"; }).join("") + "</tr>";
        }).join("") + "</tbody></table></div>";
    } else if (item.type === "diagram") {
      // مخطط SVG بسيط: حويصلة + شعيرة دموية + أسهم الغازات
      inner = "<h3>" + esc(item.label) + "</h3>" +
        '<svg viewBox="0 0 340 150" role="img" aria-label="' + esc(item.label) + '">' +
        '<circle cx="120" cy="70" r="52" class="alv"/>' +
        '<circle cx="100" cy="55" r="10" class="alv-inner"/><circle cx="140" cy="85" r="13" class="alv-inner"/><circle cx="125" cy="45" r="7" class="alv-inner"/>' +
        '<path d="M185 25 C 235 45, 235 95, 185 120" class="capillary"/>' +
        '<path d="M175 55 L 215 62" class="gas o2"/><path d="M215 92 L 175 86" class="gas co2"/>' +
        '<text x="120" y="140" class="svg-label">الحويصلة الهوائية</text>' +
        '<text x="262" y="78" class="svg-label">شعيرة دموية</text>' +
        '<text x="188" y="48" class="svg-gas o2-text">O₂ ←</text>' +
        '<text x="180" y="112" class="svg-gas co2-text">← CO₂</text>' +
        "</svg><p class='caption'>" + esc(item.caption) + "</p>";
    } else if (item.type === "quiz") {
      inner = "<h3>✍️ " + esc(item.question) + '</h3><div class="quiz-options">' +
        item.options.map(function (o, i) {
          return '<button type="button" class="quiz-btn" data-quiz="' + item.id + '" data-index="' + i + '">' + esc(o.text) + "</button>";
        }).join("") + '</div><p class="quiz-feedback" hidden></p>';
    }
    return '<article class="board-item type-' + item.type + '" id="el-' + item.id +
      '" data-id="' + item.id + '" tabindex="0" role="button" title="اضغط للسؤال عن هذا العنصر">' + inner + "</article>";
  }

  function renderUpTo(index) {
    // إعادة بناء السبورة حتى الخطوة المطلوبة (يدعم السابق/التالي)
    shown = {};
    var html = "";
    for (var i = 0; i <= index && i < lesson.beats.length; i++) {
      lesson.beats[i].add.forEach(function (item) {
        shown[item.id] = item;
        html += elementHTML(item);
      });
    }
    els.content.innerHTML = html;
    bindBoardItems();
  }

  function bindBoardItems() {
    els.content.querySelectorAll(".board-item").forEach(function (node) {
      node.addEventListener("click", function (e) {
        if (e.target.closest(".quiz-btn")) return;
        askAbout(node.dataset.id);
      });
    });
    els.content.querySelectorAll(".quiz-btn").forEach(function (btn) {
      btn.addEventListener("click", function () { answerQuiz(btn); });
    });
  }

  /* ---------- التأشير الحي ---------- */
  function highlight(id) {
    els.content.querySelectorAll(".board-item.active").forEach(function (n) {
      n.classList.remove("active");
    });
    var node = document.getElementById("el-" + id);
    if (!node) { els.pointer.style.opacity = "0"; return; }
    node.classList.add("active");
    node.scrollIntoView({ behavior: "smooth", block: "nearest" });
    // تحريك المؤشر إلى زاوية العنصر داخل السبورة
    requestAnimationFrame(function () {
      var b = els.board.getBoundingClientRect();
      var r = node.getBoundingClientRect();
      els.pointer.style.opacity = "1";
      els.pointer.style.transform =
        "translate(" + (r.right - b.left - 14) + "px," + (r.top - b.top + els.board.scrollTop - 10) + "px)";
    });
  }

  /* ---------- تشغيل الدرس ---------- */
  function setState(next, label) {
    state = next;
    els.state.textContent = label;
    els.play.textContent =
      next === "teaching" ? "⏸ إيقاف مؤقت" :
      next === "paused" ? "▶ أكمل" :
      beatIndex >= 0 ? "▶ أكمل الدرس" : "▶ ابدأ الدرس";
  }

  function showBeat(index, speakIt) {
    beatIndex = Math.max(0, Math.min(index, lesson.beats.length - 1));
    var beat = lesson.beats[beatIndex];
    renderUpTo(beatIndex);
    els.narration.textContent = beat.narration;
    els.beat.textContent = "خطوة " + (beatIndex + 1) + " من " + lesson.beats.length;
    els.progress.style.width = ((beatIndex + 1) / lesson.beats.length) * 100 + "%";
    highlight(beat.highlight);
    if (speakIt) {
      setState("teaching", "يشرح الآن…");
      speak(beat.narration, function () {
        if (state !== "teaching") return;
        // خطوة فيها اختبار: نتوقف وننتظر إجابة الطالب بدل التقدم التلقائي
        if (beat.add.some(function (i) { return i.type === "quiz"; })) {
          setState("paused", "بانتظار إجابتك على السبورة");
        } else if (beatIndex < lesson.beats.length - 1) showBeat(beatIndex + 1, true);
        else setState("idle", "انتهى الدرس — اسألني ما تريد");
      });
    }
  }

  els.play.addEventListener("click", function () {
    if (state === "teaching") {
      stopSpeaking();
      setState("paused", "متوقف مؤقتاً");
    } else if (beatIndex < 0) {
      showBeat(0, true);
    } else {
      showBeat(beatIndex, true);
    }
  });
  els.next.addEventListener("click", function () { stopSpeaking(); showBeat(beatIndex + 1, state === "teaching"); });
  els.prev.addEventListener("click", function () { stopSpeaking(); showBeat(beatIndex - 1, state === "teaching"); });
  els.restart.addEventListener("click", function () {
    stopSpeaking(); hideDetour(); showBeat(0, true);
  });

  /* ---------- السؤال عن عنصر + الإجابة الجانبية ---------- */
  function askAbout(id) {
    var item = shown[id];
    if (!item) return;
    contextElement = item;
    var name = item.title || item.label || item.text || item.question || "هذا العنصر";
    els.contextChip.hidden = false;
    els.contextChip.textContent = "سؤالك عن: " + name + " ✕";
    els.question.placeholder = "اسأل عن «" + name + "»…";
    els.question.focus();
    highlight(id);
  }
  els.contextChip.addEventListener("click", function () {
    contextElement = null;
    els.contextChip.hidden = true;
    els.question.placeholder = "مثال: ما وظيفة الحويصلات الهوائية؟";
  });

  function findAnswer(question) {
    var q = question || "";
    for (var i = 0; i < knowledge.length; i++) {
      if (knowledge[i].keys.some(function (k) { return q.indexOf(k) !== -1; })) return knowledge[i];
    }
    if (contextElement) {
      return {
        answer: "سؤال جيد عن هذا الجزء من الدرس. " +
          (lesson.beats[beatIndex] ? lesson.beats[beatIndex].narration : "") +
          " في النسخة الكاملة سيجيب نموذج لغوي يعرف سياق الدرس كاملاً.",
        focus: contextElement.id,
      };
    }
    return {
      answer: "في هذه النسخة التجريبية أجيب عن مفاهيم درس الجهاز التنفسي: الحويصلات، الحجاب الحاجز، الأكسجين، ثاني أكسيد الكربون، الشهيق والزفير. جرّب أن تسأل عن واحد منها، أو اضغط أي عنصر على السبورة.",
      focus: null,
    };
  }

  function showDetour(question, answer) {
    els.detour.hidden = false;
    els.detour.innerHTML =
      "<h3>💬 سؤالك</h3><p class='q'>" + esc(question) + "</p>" +
      "<h3>جواب المعلّم</h3><p>" + esc(answer) + "</p>";
    els.detour.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function hideDetour() {
    els.detour.hidden = true;
    els.detour.innerHTML = "";
    els.resume.hidden = true;
  }

  function answerQuestion(question) {
    if (!question.trim()) return;
    stopSpeaking();
    setState("answering", "يجيب عن سؤالك…");
    var found = findAnswer(question);
    showDetour(question, found.answer);
    els.narration.textContent = found.answer;
    if (found.focus) highlight(found.focus);
    els.resume.hidden = beatIndex < 0;
    speak(found.answer, function () {
      if (state === "answering") setState("paused", "بانتظارك — أكمل الدرس متى شئت");
    });
  }

  els.askForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var q = els.question.value;
    els.question.value = "";
    answerQuestion(q);
  });

  els.resume.addEventListener("click", function () {
    hideDetour();
    if (beatIndex >= 0) showBeat(beatIndex, true);
  });

  /* ---------- المقاطعة الفورية (Barge-in) ---------- */
  els.barge.addEventListener("click", function () {
    // 1) إيقاف صوت المعلّم فوراً — هذا قلب تجربة المقاطعة
    stopSpeaking();
    if (recognition) { try { recognition.stop(); } catch (e) {} recognition = null; }
    setState("listening", "أسمعك… تفضّل بسؤالك");
    els.narration.textContent = "توقفت عن الشرح. اسألني بصوتك أو اكتب سؤالك، ثم نكمل الدرس من نفس النقطة.";
    els.resume.hidden = beatIndex < 0;

    // 2) محاولة الاستماع الصوتي إن دعمها المتصفح
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { els.question.focus(); return; }
    recognition = new SR();
    recognition.lang = "ar-SA";
    recognition.interimResults = false;
    recognition.onresult = function (ev) {
      var text = ev.results[0][0].transcript;
      recognition = null;
      answerQuestion(text);
    };
    recognition.onerror = function () {
      recognition = null;
      els.state.textContent = "لم أسمعك جيداً — اكتب سؤالك";
      els.question.focus();
    };
    recognition.onend = function () { recognition = null; };
    try { recognition.start(); } catch (e) { els.question.focus(); }
  });

  /* ---------- الاختبار التفاعلي ---------- */
  function answerQuiz(btn) {
    var beat = lesson.beats.find(function (b) {
      return b.add.some(function (i) { return i.id === btn.dataset.quiz; });
    });
    var quiz = beat.add.find(function (i) { return i.id === btn.dataset.quiz; });
    var opt = quiz.options[Number(btn.dataset.index)];
    var box = btn.closest(".board-item");
    var feedback = box.querySelector(".quiz-feedback");
    box.querySelectorAll(".quiz-btn").forEach(function (b) { b.classList.remove("correct", "wrong"); });
    btn.classList.add(opt.correct ? "correct" : "wrong");
    feedback.hidden = false;
    feedback.textContent = opt.correct ? quiz.explain : quiz.retry;
    stopSpeaking();
    setState("paused", opt.correct ? "إجابة صحيحة 🎉" : "حاول مرة أخرى");
    speak(opt.correct ? quiz.explain : quiz.retry, function () {
      // بعد الإجابة الصحيحة نكمل الدرس تلقائياً ما لم يقاطع الطالب
      if (opt.correct && state === "paused" && beatIndex < lesson.beats.length - 1) {
        showBeat(beatIndex + 1, true);
      }
    });
  }

  // عرض أولي هادئ: عنوان الدرس فقط حتى يبدأ الطالب
  renderUpTo(0);
  beatIndex = 0;
  els.beat.textContent = "خطوة 1 من " + lesson.beats.length;
  els.progress.style.width = (1 / lesson.beats.length) * 100 + "%";
  highlight(lesson.beats[0].highlight);
  beatIndex = -1; // البدء الفعلي من الخطوة الأولى عند الضغط
})();
