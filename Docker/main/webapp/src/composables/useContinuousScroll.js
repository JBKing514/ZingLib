import { nextTick, ref } from "vue";

export function useContinuousScroll({ continuousRootRef, currentPageRef, onPageChange }) {
  const continuousPageRefs = ref([]);
  let scrollRaf = 0;
  // ZING-19: the page a jump landed on, and the offset it landed at -- one
  // bounded correction when the target's image finishes loading and its real
  // height shifts the offsets below it. Bookkeeping only.
  let landingPage = 0;
  let landingTop = 0;

  function setContinuousPageRef(el, index) {
    if (!el) return;
    continuousPageRefs.value[index] = el;
  }

  function resetContinuousPageRefs() {
    continuousPageRefs.value = [];
    landingPage = 0;
  }

  function scrollToContinuousPage(page) {
    nextTick(() => {
      const root = continuousRootRef?.value;
      const el = continuousPageRefs.value[Number(page) - 1];
      if (!root || !el) return;
      const top = Number(el.offsetTop || 0);
      // ZING-19: a long jump must not smooth-sweep every page in between --
      // each passed page fires its image request and starves the target.
      // Beyond two viewport heights, land directly; a short hop keeps the
      // smooth animation. Either way the landing is armed for the one-shot
      // post-load correction below.
      const vh = Number(root.clientHeight || 0);
      const far = vh > 0 && Math.abs(top - Number(root.scrollTop || 0)) > 2 * vh;
      root.scrollTo({ top, behavior: far ? "auto" : "smooth" });
      landingPage = Number(page || 0);
      landingTop = top;
    });
  }

  // ZING-19: the target page of a jump can still be loading when the scroll
  // lands -- its real image height then shifts every offset below it. Correct
  // ONCE, only when the measured offset actually moved (<=1px is rounding).
  function noteContinuousImageLoaded(page) {
    if (!landingPage || Number(page || 0) !== landingPage) return;
    const landed = landingPage;
    const landedTop = landingTop;
    landingPage = 0;
    nextTick(() => {
      const root = continuousRootRef?.value;
      const el = continuousPageRefs.value[landed - 1];
      if (!root || !el) return;
      const nextTop = Number(el.offsetTop || 0);
      if (Math.abs(nextTop - landedTop) > 1) {
        root.scrollTo({ top: nextTop, behavior: "auto" });
      }
    });
  }

  function updateCurrentPageFromContinuous() {
    const root = continuousRootRef?.value;
    if (!root) return;
    const rootTop = Number(root.getBoundingClientRect().top || 0);
    let bestPage = Number(currentPageRef?.value || 1);
    let bestDist = Number.POSITIVE_INFINITY;

    for (let i = 0; i < continuousPageRefs.value.length; i += 1) {
      const el = continuousPageRefs.value[i];
      if (!el) continue;
      const y = Number(el.getBoundingClientRect().top || 0) - rootTop;
      const dist = Math.abs(y);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = i + 1;
      }
    }

    if (bestPage !== Number(currentPageRef?.value || 1) && typeof onPageChange === "function") {
      onPageChange(bestPage);
    }
  }

  function onContinuousScroll() {
    if (scrollRaf) return;
    scrollRaf = window.requestAnimationFrame(() => {
      scrollRaf = 0;
      updateCurrentPageFromContinuous();
    });
  }

  function disposeContinuousScroll() {
    landingPage = 0;
    if (scrollRaf) {
      window.cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
  }

  return {
    setContinuousPageRef,
    resetContinuousPageRefs,
    scrollToContinuousPage,
    noteContinuousImageLoaded,
    onContinuousScroll,
    disposeContinuousScroll,
  };
}
