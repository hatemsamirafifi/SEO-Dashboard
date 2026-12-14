import { SeRankingSettingsCard } from "./SeRankingSettingsCard";
import { DataforseoSettingsSection } from "./DataforseoSettingsSection";
import { AdditionalSerpProviderCard } from "./AdditionalSerpProviderCard";
import { MangoolsSettingsCard } from "./MangoolsSettingsCard";
import { GoogleAdsKeywordPlannerSettingsCard } from "./GoogleAdsKeywordPlannerSettingsCard";
import { BrightDataKgrSettingsCard } from "./BrightDataKgrSettingsCard";
import { OpenPageRankSettingsCard } from "./OpenPageRankSettingsCard";

export function SerpProvidersSettingsSection({
  projectId,
}: {
  projectId?: string;
}) {
  return (
    <div className="space-y-4">
      <SeRankingSettingsCard projectId={projectId} />
      <OpenPageRankSettingsCard projectId={projectId} />
      <MangoolsSettingsCard projectId={projectId} />
      <BrightDataKgrSettingsCard projectId={projectId} />
      <GoogleAdsKeywordPlannerSettingsCard />
      <DataforseoSettingsSection
        scope={projectId ? "project" : "organization"}
        projectId={projectId}
      />
      <AdditionalSerpProviderCard provider="serper" projectId={projectId} />
      <AdditionalSerpProviderCard provider="zenserp" projectId={projectId} />
    </div>
  );
}
