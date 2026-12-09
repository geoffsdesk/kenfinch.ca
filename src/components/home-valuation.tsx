"use client";

/**
 * Home valuation request on /sell and /sell-condo-oakville.
 *
 * One form: the property (five core fields, optional extras) and who to send
 * the valuation to. Submitting stores a `valuation` lead with source
 * `valuation-expert-opinion`, which emails Ken the details so he can prepare a
 * comparative market analysis, and (when the server says the lead is real)
 * fires the lead conversion with the lead id.
 *
 * There is no automated estimate: the number comes from Ken.
 */

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useToast } from '@/hooks/use-toast';

import { submitLead } from '@/lib/leads/client';
import { trackExpertOpinionRequest } from '@/lib/analytics';
import { useFormGuard } from '@/lib/leads/form-guard';
import { HoneypotField } from '@/components/honeypot-field';
import { AddressInput } from '@/components/address-input';
import { CONTACT, REAL_ESTATE } from '@/lib/site';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Loader2, User, Mail, Phone, ChevronDown, CheckCircle2, Send } from 'lucide-react';

/** Optional whole-number fields are kept as text so "not answered" stays distinct from 0. */
const optionalCount = z
  .string()
  .trim()
  .regex(/^\d{0,2}$/, { message: 'Please enter a whole number.' });

const formSchema = z.object({
  // Property: core
  address: z.string().trim().min(5, { message: 'Please enter a street address.' }).max(300),
  homeType: z.string({ required_error: 'Please select a home type.' }),
  bedroomsAboveGrade: z.coerce.number().int().min(0, { message: 'Cannot be negative.' }).max(20),
  bathrooms: z.coerce.number().min(1, { message: 'Must have at least 1 bathroom.' }).max(20),
  squareFootage: z.string({ required_error: 'Please select a square footage range.' }),
  // Property: optional extras. Left blank means "not provided"; nothing is assumed.
  bedroomsBelowGrade: optionalCount,
  yearBuilt: z.string(),
  finishedBasement: z.string(),
  garageSpaces: optionalCount,
  parkingSpaces: optionalCount,
  renovated: z.boolean(),
  notes: z.string().trim().max(1000, { message: 'Please keep this under 1,000 characters.' }),
  // Contact
  name: z.string().trim().min(2, { message: 'Please enter your name.' }).max(120),
  email: z.string().trim().email({ message: 'Please enter a valid email address.' }),
  phone: z.string().trim().max(30),
}).refine(data => data.bedroomsAboveGrade + Number(data.bedroomsBelowGrade || 0) > 0, {
    message: "Total number of bedrooms must be at least 1.",
    path: ["bedroomsAboveGrade"],
}).refine(data => data.garageSpaces === '' || data.parkingSpaces === '' || Number(data.garageSpaces) <= Number(data.parkingSpaces), {
    message: "Garage spaces cannot exceed total parking spaces.",
    path: ["garageSpaces"],
});

type FormValues = z.infer<typeof formSchema>;

const homeTypeOptions = [
    { value: 'Detached', label: 'Detached' },
    { value: 'Semi-Detached', label: 'Semi-Detached' },
    { value: 'Townhouse', label: 'Townhouse' },
    { value: 'Condo Apartment', label: 'Condo Apartment' },
]

const squareFootageOptions = [
    { value: '600', label: '< 700' },
    { value: '900', label: '700 - 1,100' },
    { value: '1300', label: '1,100 - 1,500' },
    { value: '1750', label: '1,500 - 2,000' },
    { value: '2250', label: '2,000 - 2,500' },
    { value: '2750', label: '2,500 - 3,000' },
    { value: '3250', label: '3,000 - 3,500' },
    { value: '4250', label: '3,500 - 5,000' },
    { value: '5500', label: '5,000 +' },
]

const yearBuiltOptions = [
    { value: '2', label: '0-5 years' },
    { value: '10', label: '6-15 years' },
    { value: '23', label: '16-30 years' },
    { value: '40', label: '31-50 years' },
    { value: '75', label: '51-99 years' },
    { value: '100', label: '100+ years' },
]

const finishedBasementOptions = [
    { value: 'true', label: 'Yes' },
    { value: 'false', label: 'No' },
]

const DEFAULTS: FormValues = {
  address: '',
  homeType: 'Detached',
  bedroomsAboveGrade: 3,
  bathrooms: 2,
  squareFootage: '2250',
  bedroomsBelowGrade: '',
  yearBuilt: '',
  finishedBasement: '',
  garageSpaces: '',
  parkingSpaces: '',
  renovated: false,
  notes: '',
  name: '',
  email: '',
  phone: '',
};

/** Property details as stored on the lead and shown to Ken. Unanswered optional fields are left out. */
export function propertyRecord(values: FormValues): Record<string, string | number> {
  const label = (options: { value: string; label: string }[], value: string) => options.find(opt => opt.value === value)?.label ?? '';
  const record: Record<string, string | number> = {
    'Home type': values.homeType,
    'Bedrooms (above grade)': values.bedroomsAboveGrade,
    'Bathrooms': values.bathrooms,
    'Square footage': label(squareFootageOptions, values.squareFootage),
  };
  if (values.bedroomsBelowGrade !== '') record['Bedrooms (below grade)'] = Number(values.bedroomsBelowGrade);
  if (values.yearBuilt) record['Age of home'] = label(yearBuiltOptions, values.yearBuilt);
  if (values.finishedBasement) record['Finished basement'] = label(finishedBasementOptions, values.finishedBasement);
  if (values.garageSpaces !== '') record['Garage spaces'] = Number(values.garageSpaces);
  if (values.parkingSpaces !== '') record['Parking spaces'] = Number(values.parkingSpaces);
  if (values.renovated) record['Recently renovated'] = 'Yes';
  return record;
}

function HomeValuation() {
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { toast } = useToast();
  const guard = useFormGuard('valuation');

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: DEFAULTS,
  });

  async function onSubmit(values: FormValues) {
    try {
      const res = await submitLead({
        type: 'valuation',
        name: values.name,
        email: values.email,
        phone: values.phone || undefined,
        address: values.address,
        property: propertyRecord(values),
        message: values.notes || undefined,
        source: 'valuation-expert-opinion',
        page: typeof window !== 'undefined' ? window.location.pathname : undefined,
        ...(await guard.guardPayload()),
      });
      if (!res.ok) throw new Error(res.error);

      // Held and test leads never count as conversions.
      if (res.track) {
        trackExpertOpinionRequest({ name: values.name, email: values.email, source: 'valuation-expert-opinion', leadId: res.leadId });
      }
      setRequestedFor(values.address);
    } catch (e) {
      console.error("Error submitting valuation request: ", e);
      toast({
        variant: "destructive",
        title: "Submission Failed",
        description: "There was a problem submitting your request. Please try again.",
      });
    }
  }

  function reset() {
    setRequestedFor(null);
    setDetailsOpen(false);
    form.reset(DEFAULTS);
  }

  if (requestedFor !== null) {
    return (
      <Card className="w-full" data-testid="valuation-requested">
        <CardHeader className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-green-100">
            <CheckCircle2 className="h-6 w-6 text-green-700" />
          </div>
          <CardTitle className="font-headline text-3xl">Ken has your request</CardTitle>
          <CardDescription>
            Ken will prepare a comparative market analysis for {requestedFor} and follow up personally.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-center text-sm text-muted-foreground">
          <p>
            If it is urgent, call or text Ken directly at{' '}
            <a href={CONTACT.phoneHref} className="font-medium text-primary hover:underline">{CONTACT.phoneDisplay}</a>.
          </p>
        </CardContent>
        <CardFooter className="flex-col gap-4">
          <Button variant="outline" onClick={reset} className="w-full md:w-auto">Start a New Request</Button>
        </CardFooter>
      </Card>
    );
  }

  const submitting = form.formState.isSubmitting;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Home Details</CardTitle>
        <CardDescription>Tell Ken about your home and he will prepare a comparative market analysis from recent sales near you.</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form {...guard.formEventHandlers} onSubmit={form.handleSubmit(onSubmit)} className="space-y-6" data-testid="valuation-form">
            <FormField
              control={form.control}
              name="address"
              render={({ field }) => (
                  <FormItem>
                  <FormLabel>Street Address</FormLabel>
                  <FormControl>
                      <AddressInput
                        name={field.name}
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        placeholder="e.g., 123 Maple Street, Oakville, ON"
                      />
                  </FormControl>
                  <FormMessage />
                  </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="homeType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Home Type</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Select a home type" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {homeTypeOptions.map(option => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid grid-cols-2 gap-4 md:gap-6">
                <FormField
                control={form.control}
                name="bedroomsAboveGrade"
                render={({ field }) => (
                    <FormItem>
                    <FormLabel>Bedrooms (Above Grade)</FormLabel>
                    <FormControl>
                        <Input type="number" {...field} />
                    </FormControl>
                    <FormMessage />
                    </FormItem>
                )}
                />
                <FormField
                control={form.control}
                name="bathrooms"
                render={({ field }) => (
                    <FormItem>
                    <FormLabel>Bathrooms</FormLabel>
                    <FormControl>
                        <Input type="number" step="0.5" {...field} />
                    </FormControl>
                    <FormMessage />
                    </FormItem>
                )}
                />
            </div>

            <FormField
                control={form.control}
                name="squareFootage"
                render={({ field }) => (
                    <FormItem>
                    <FormLabel>Square Footage</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                        <SelectTrigger>
                            <SelectValue placeholder="Select a square footage range" />
                        </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                            {squareFootageOptions.map(option => (
                                <SelectItem key={option.value} value={option.value}>
                                    {option.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <FormMessage />
                    </FormItem>
                )}
            />

            {/* Optional extras, collapsed so the form stays short. */}
            <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen} className="rounded-lg border">
              <CollapsibleTrigger asChild>
                <button type="button" className="flex w-full items-center justify-between px-4 py-3 text-sm font-semibold" data-testid="valuation-details-toggle">
                  <span>More about the home <span className="font-normal text-muted-foreground">(optional)</span></span>
                  <ChevronDown className={cn('h-4 w-4 transition-transform', detailsOpen && 'rotate-180')} />
                </button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-6 px-4 pb-4 pt-2">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <FormField
                    control={form.control}
                    name="bedroomsBelowGrade"
                    render={({ field }) => (
                        <FormItem>
                        <FormLabel>Bedrooms (Below Grade)</FormLabel>
                        <FormControl>
                            <Input type="text" inputMode="numeric" {...field} />
                        </FormControl>
                        <FormMessage />
                        </FormItem>
                    )}
                    />
                    <FormField
                      control={form.control}
                      name="yearBuilt"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Age of Home</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Select the age range of the home" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {yearBuiltOptions.map(option => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                     <FormField
                      control={form.control}
                      name="finishedBasement"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Finished Basement</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Is the basement finished?" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {finishedBasementOptions.map(option => (
                                <SelectItem key={option.value} value={option.value}>
                                  {option.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                    control={form.control}
                    name="garageSpaces"
                    render={({ field }) => (
                        <FormItem>
                        <FormLabel>Total Garage Parking Spaces</FormLabel>
                        <FormControl>
                            <Input type="text" inputMode="numeric" {...field} />
                        </FormControl>
                        <FormMessage />
                        </FormItem>
                    )}
                    />
                </div>
                <FormField
                control={form.control}
                name="parkingSpaces"
                render={({ field }) => (
                    <FormItem>
                    <FormLabel>Total Parking Spaces</FormLabel>
                    <FormControl>
                        <Input type="text" inputMode="numeric" {...field} />
                    </FormControl>
                    <FormDescription>
                        Including garage and driveway.
                    </FormDescription>
                    <FormMessage />
                    </FormItem>
                )}
                />
                <FormField
                  control={form.control}
                  name="renovated"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-md border p-4">
                      <FormControl>
                        <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
                      </FormControl>
                      <div className="space-y-1 leading-none">
                        <FormLabel>Recently Renovated</FormLabel>
                        <FormDescription>
                          Check this box if the home has had significant renovations in the last 5 years.
                        </FormDescription>
                      </div>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="notes"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Anything Else Ken Should Know</FormLabel>
                      <FormControl>
                        <Textarea placeholder="Upgrades, lot features, your timing..." {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CollapsibleContent>
            </Collapsible>

            <div className="space-y-4" id="valuation-contact">
              <p className="text-sm font-semibold">Where should Ken send it?</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                      <FormItem>
                      <FormLabel>Full Name</FormLabel>
                      <FormControl>
                          <div className="relative">
                              <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                              <Input placeholder="John Doe" autoComplete="name" {...field} className="pl-10" data-testid="valuation-name" />
                          </div>
                      </FormControl>
                      <FormMessage />
                      </FormItem>
                  )}
                  />
                  <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                      <FormItem>
                      <FormLabel>Email Address</FormLabel>
                      <FormControl>
                          <div className="relative">
                              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                              <Input type="email" placeholder="you@example.com" autoComplete="email" {...field} className="pl-10" data-testid="valuation-email" />
                          </div>
                      </FormControl>
                      <FormMessage />
                      </FormItem>
                  )}
                  />
              </div>
              <FormField
                  control={form.control}
                  name="phone"
                  render={({ field }) => (
                      <FormItem>
                      <FormLabel>Phone Number (Optional)</FormLabel>
                      <FormControl>
                          <div className="relative">
                              <Phone className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                              <Input type="tel" placeholder="(123) 456-7890" autoComplete="tel" {...field} className="pl-10" data-testid="valuation-phone" />
                          </div>
                      </FormControl>
                      <FormMessage />
                      </FormItem>
                  )}
                  />
            </div>

            <HoneypotField id="hv-referral" {...guard.honeypotProps} />
            <Button type="submit" size="lg" className="w-full" disabled={submitting} data-testid="valuation-submit">
              {submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
              Request My Home Valuation
            </Button>
            <p className="text-[11px] leading-relaxed text-muted-foreground text-center">
              Free, no obligation. {CONTACT.name}, {REAL_ESTATE.title}, {REAL_ESTATE.brokerage}.
            </p>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

export { HomeValuation };
