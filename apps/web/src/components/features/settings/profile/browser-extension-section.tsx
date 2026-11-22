"use client";

import { USER_DEFAULT_VALUES } from "@jobpilot/contracts/user";
import { FormSection } from "@/components/ui/form";
import { withForm } from "@/components/ui/form/tanstack";

export const BrowserExtensionSection = withForm({
  defaultValues: USER_DEFAULT_VALUES,
  render: function BrowserExtensionSection({ form }) {
    return (
      <FormSection
        title="Browser automation"
        description="The agent drives your browser through the Playwright Extension, keeping its tabs in a background group you can open whenever you want to watch or act (like solving a captcha)."
      >
        <form.AppField name="browserExtensionToken">
          {(field) => (
            <field.TextField
              label="Playwright extension token"
              helperText="Install the Playwright Extension in Chrome or Edge, open its page, and copy the token here. It is per browser profile — use the browser profile where the extension is installed. Changes apply to newly started sessions."
            />
          )}
        </form.AppField>
      </FormSection>
    );
  },
});
