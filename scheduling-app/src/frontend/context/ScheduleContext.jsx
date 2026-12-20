import { createContext, useContext } from 'react';
import { useSchedule } from '../hooks/useSchedule';
import { StaffPhotosProvider } from '../components/StaffFace';

const ScheduleContext = createContext(null);

export function ScheduleProvider({ children }) {
  const schedule = useSchedule();
  return (
    <ScheduleContext.Provider value={schedule}>
      <StaffPhotosProvider staff={schedule.staff}>
        {children}
      </StaffPhotosProvider>
    </ScheduleContext.Provider>
  );
}

export function useScheduleContext() {
  return useContext(ScheduleContext);
}
