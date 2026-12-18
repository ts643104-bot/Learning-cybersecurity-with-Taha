export function isLessonProgressComplete(progress) {
  return progress?.completed === true
    && progress.homeworkCompleted === true
    && progress.quizPassed === true
    && progress.assessmentVersion === 1;
}

export function canStartLesson(user, consentStatus) {
  return Boolean(user?.emailVerified && consentStatus === "accepted");
}

export function hasCompletedEarlierLessons(lessons, lessonIndex, progress = {}) {
  if (lessonIndex <= 0) return true;
  return lessons.slice(0, lessonIndex).every((lesson) => isLessonProgressComplete(progress?.[lesson.id]));
}
