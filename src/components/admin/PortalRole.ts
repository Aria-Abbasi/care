"use client";

import { createContext, useContext } from "react";

export const RoleContext = createContext("");
export const usePortalRole = () => useContext(RoleContext);
