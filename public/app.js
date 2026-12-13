const state = {
  round: 0,
  projectDescription: "",
  lastExplanation: "",
  lastResult: null,
};

const els = {
  configBanner: document.getElementById("configBanner"),
  errorBanner: document.getElementById("errorBanner"),
  setupCard: document.getElementById("setupCard"),
  initialForm: document.getElementById("initialForm"),
  projectDescription: document.getElementById("projectDescription"),
  explanation: document.getElementById("explanation"),
  submitBtn: document.getElementById("submitBtn"),
  sampleBtn: document.getElementById("sampleBtn"),
  resultsSection: document.getElementById("resultsSection"),
  roundLabel: document.getElementById("roundLabel"),
  resetBtn: document.getElementById("resetBtn"),
  singleScoreView: document.getElementById("singleScoreView"),
  singleScoreValue: document.getElementById("singleScoreValue"),
  compareScoreView: document.getElementById("compareScoreView"),
  beforeScoreValue: document.getElementById("beforeScoreValue"),
  afterScoreValue: document.getElementById("afterScoreValue"),
  deltaBadge: document.getElementById("deltaBadge"),
  verdictText: document.getElementById("verdictText"),
  improvementSummaryText: document.getElementById("improvementSummaryText"),
  followUpText: document.getElementById("followUpText"),
  gapMapList: document.getElementById("gapMapList"),
  retryForm: document.getElementById("retryForm"),
  retryExplanation: document.getElementById("retryExplanation"),
  retryBtn: document.getElementById("retryBtn"),
  copyPrevBtn: document.getElementById("copyPrevBtn"),
};

function showError(message) {
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove("hidden");
}

function clearError() {
  els.errorBanner.textContent = "";
  els.errorBanner.classList.add("hidden");
}

function setBusy(button, busy, busyLabel, idleLabel) {
  button.disabled = busy;
  button.textContent = busy ? busyLabel : idleLabel;
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return;
    const data = await res.json();
    els.configBanner.classList.toggle("hidden", Boolean(data.configured));
  } catch {
    // Ignore transient startup checks.
  }
}

async function evaluate({ projectDescription, explanation, previousRound }) {
  const res = await fetch("/api/evaluate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectDescription, explanation, previousRound }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || `Request failed (${res.status}).`);
  }
  return payload;
}

function renderScore(result) {
  els.roundLabel.textContent = `Round ${state.round}`;

  if (result.previousScore === null || result.previousScore === undefined) {
    els.singleScoreView.classList.remove("hidden");
    els.compareScoreView.classList.add("hidden");
    els.singleScoreValue.textContent = String(result.score);
  } else {
    els.singleScoreView.classList.add("hidden");
    els.compareScoreView.classList.remove("hidden");
    els.beforeScoreValue.textContent = String(result.previousScore);
    els.afterScoreValue.textContent = String(result.score);

    const delta = result.score - result.previousScore;
    const sign = delta > 0 ? "+" : "";
    els.deltaBadge.textContent = `${sign}${delta} pts`;
    els.deltaBadge.className = `delta-pill ${
      delta > 0 ? "delta-up" : delta < 0 ? "delta-down" : "delta-flat"
    }`;
  }

  els.verdictText.textContent = result.verdict;

  if (result.improvementSummary) {
    els.improvementSummaryText.textContent = `What improved: ${result.improvementSummary}`;
    els.improvementSummaryText.classList.remove("hidden");
  } else {
    els.improvementSummaryText.textContent = "";
    els.improvementSummaryText.classList.add("hidden");
  }
}

function renderGapMap(points) {
  els.gapMapList.replaceChildren();

  for (const pt of points) {
    const card = document.createElement("article");
    card.className = "point-card";

    const top = document.createElement("div");
    top.className = "point-top";

    const title = document.createElement("h3");
    title.className = "point-title";
    title.textContent = pt.label;

    const badges = document.createElement("div");
    badges.className = "point-badges";

    if (pt.improved && pt.previousStatus) {
      const improvedPill = document.createElement("span");
      improvedPill.className = "improved-pill";
      improvedPill.textContent = `${pt.previousStatus} → ${pt.status}`;
      badges.appendChild(improvedPill);
    }

    const statusPill = document.createElement("span");
    statusPill.className = `status-pill status-${pt.status}`;
    statusPill.textContent = pt.status;
    badges.appendChild(statusPill);

    top.append(title, badges);
    card.appendChild(top);

    const feedback = document.createElement("p");
    feedback.className = "point-feedback";
    feedback.textContent = pt.feedback;
    card.appendChild(feedback);

    if (pt.improvement) {
      const progress = document.createElement("p");
      progress.className = "point-progress";
      progress.textContent = `Progress: ${pt.improvement}`;
      card.appendChild(progress);
    }

    if (pt.hint) {
      const hint = document.createElement("p");
      hint.className = "point-hint";
      hint.textContent = `Hint: ${pt.hint}`;
      card.appendChild(hint);
    }

    els.gapMapList.appendChild(card);
  }
}

function renderResults(result) {
  renderScore(result);
  els.followUpText.textContent = result.followUpQuestion;
  renderGapMap(result.points);

  els.setupCard.classList.add("hidden");
  els.sampleBtn.classList.add("hidden");
  els.resultsSection.classList.remove("hidden");
  els.resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

els.sampleBtn.addEventListener("click", () => {
  els.projectDescription.value =
    "QueueCut: a campus dining pre-order web app using React, Node.js, and Postgres that lets students pick 10-minute pickup slots to skip lunch lines.";
  els.explanation.value =
    "Students open the app, pick food from a cafeteria menu, and select a time slot so the kitchen cooks it before they arrive. It saves people from waiting 20 minutes in line.";
  clearError();
});

els.initialForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();

  const projectDescription = els.projectDescription.value.trim();
  const explanation = els.explanation.value.trim();
  if (!projectDescription || !explanation) {
    showError("Fill in both the project description and your explanation.");
    return;
  }

  setBusy(els.submitBtn, true, "Evaluating...", "Defend My Project");
  try {
    const result = await evaluate({ projectDescription, explanation, previousRound: null });
    state.round = 1;
    state.projectDescription = projectDescription;
    state.lastExplanation = explanation;
    state.lastResult = result;
    els.retryExplanation.value = "";
    renderResults(result);
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(els.submitBtn, false, "Evaluating...", "Defend My Project");
  }
});

els.retryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();

  const retryText = els.retryExplanation.value.trim();
  if (!retryText) {
    showError("Write your retry explanation before submitting.");
    return;
  }

  setBusy(els.retryBtn, true, "Scoring Retry...", "Submit Retry");
  try {
    const previousRound = {
      score: state.lastResult.score,
      explanation: state.lastExplanation,
      followUpQuestion: state.lastResult.followUpQuestion,
      points: state.lastResult.points.map((pt) => ({
        id: pt.id,
        label: pt.label,
        status: pt.status,
        feedback: pt.feedback,
      })),
    };

    const result = await evaluate({
      projectDescription: state.projectDescription,
      explanation: retryText,
      previousRound,
    });

    state.round += 1;
    state.lastExplanation = retryText;
    state.lastResult = result;
    els.retryExplanation.value = "";
    renderResults(result);
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(els.retryBtn, false, "Scoring Retry...", "Submit Retry");
  }
});

els.copyPrevBtn.addEventListener("click", () => {
  if (state.lastExplanation) {
    els.retryExplanation.value = state.lastExplanation;
    els.retryExplanation.focus();
  }
});

els.resetBtn.addEventListener("click", () => {
  state.round = 0;
  state.projectDescription = "";
  state.lastExplanation = "";
  state.lastResult = null;
  els.initialForm.reset();
  els.retryForm.reset();
  clearError();
  els.resultsSection.classList.add("hidden");
  els.setupCard.classList.remove("hidden");
  els.sampleBtn.classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
});

checkHealth();
