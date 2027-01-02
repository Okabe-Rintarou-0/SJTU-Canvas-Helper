import { defineDataCollection } from "./app_data";

export const courseInstructions = defineDataCollection<string>({
  name: "agent_course_instructions", version: 1, category: "state",
  validate: (value): value is string => typeof value === "string" && value.length <= 2000,
});
