export function missionsForCabin(missions, cabinId) {
  return cabinId ? missions.filter((mission) => mission.cabinId === cabinId) : missions;
}

export function officeForCabin(state, sessions, cabinId) {
  if (!cabinId) return { state, sessions };
  return {
    state: {
      ...state,
      cabins: state.cabins.filter((cabin) => cabin.id === cabinId),
      sessionTasks: (state.sessionTasks || []).filter((task) => task.cabinId === cabinId),
      questions: state.questions.filter((item) => item.cabinId === cabinId),
      approvals: state.approvals.filter((item) => item.cabinId === cabinId),
      activity: state.activity.filter((item) => item.cabinId === cabinId),
    },
    sessions: sessions.filter((session) => `ext-${session.id}` === cabinId),
  };
}
