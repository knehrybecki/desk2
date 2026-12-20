import { createContext, useContext } from "react";

/** True while the Desk lock screen covers the app. Provided by the Shell. */
export const DeskLockedContext = createContext(false);
export const useDeskLocked = () => useContext(DeskLockedContext);
